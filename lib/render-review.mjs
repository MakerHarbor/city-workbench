// Node-only review utilities. A reference is immutable within a session.
// Observations always come from a new evaluation, even on a cache hit.
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {resolve} from 'node:path'
import {planRender,withRenderSlot} from './render-budget.mjs'

const sha=x=>createHash('sha256').update(x).digest('hex')
const own=(x,k)=>Object.prototype.hasOwnProperty.call(x,k)
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&
 (Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null)
const text=x=>typeof x==='string'&&x.trim().length>0
function json(x,seen=new Set()){
 if(x===null||typeof x==='boolean'||typeof x==='string')return JSON.stringify(x)
 if(typeof x==='number'&&Number.isFinite(x))return JSON.stringify(x)
 if(!x||typeof x!=='object'||seen.has(x))throw TypeError('Use finite, acyclic JSON input')
 seen.add(x)
 // Reject properties a JSON round trip would silently omit or re-evaluate.
 const array=Array.isArray(x),keys=Reflect.ownKeys(x)
 if(array){
   if(keys.pop()!=='length'||keys.length!==x.length||keys.some((k,i)=>k!==String(i)))
     throw TypeError('Use dense arrays without named properties')
 }else{
   if(!record(x)||keys.some(k=>typeof k!=='string'))throw TypeError('Use plain data objects')
   keys.sort()
 }
 const fields=keys.map(k=>{
   const field=Object.getOwnPropertyDescriptor(x,k)
   if(!field.enumerable||!own(field,'value'))throw TypeError('Use enumerable data properties')
   return (array?'':JSON.stringify(k)+':')+json(field.value,seen)
 })
 seen.delete(x)
 return (array?'[':'{')+fields.join(',')+(array?']':'}')
}
export function digestReview(data){
 return sha(Buffer.isBuffer(data)||typeof data==='string'?data:json(data))
}

export function fixedFrameKey(input){
 const required=['code','assets','engine','renderer','camera','seed','exposure','width','height','frame','fps','clock','trafficTime','settings']
 if(!record(input)||required.some(k=>!own(input,k)))throw Error('Incomplete frame contract')
 const encoded=json({schema:1,input})
 for(const name of ['width','height','frame','seed']){
   if(!Number.isSafeInteger(input[name])||input[name]<(name==='frame'||name==='seed'?0:1))throw RangeError('Invalid '+name)
 }
 for(const name of ['fps','clock','trafficTime','exposure']){
   if(!Number.isFinite(input[name])||(['fps','exposure'].includes(name)&&input[name]<=0))throw RangeError('Invalid '+name)
 }
 for(const name of ['code','assets'])if(typeof input[name]!=='string'||!/^[0-9a-f]{64}$/.test(input[name]))throw TypeError('Expected SHA-256 for '+name)
 if(input.seed>0xffffffff)throw RangeError('Seed must fit 32 bits')
 if(!['engine','renderer'].every(k=>text(input[k])))throw TypeError('Specify renderer and version')
 if(!['camera','settings'].every(k=>record(input[k])&&Object.keys(input[k]).length))throw TypeError('Missing camera or settings')
 return sha(encoded)
}

// A parameter experiment keeps the code, assets, camera and clocks pinned.
// Return the actual edit so that a report never infers it from a file name.
export function singleChange(before,after,path){
 if(!text(path)||!path.startsWith('settings.'))throw Error('Change one scalar under settings')
 json(before);json(after)
 if(!record(before?.settings)||!record(after?.settings))throw TypeError('Expected settings objects')
 const changes=[]
 const visit=(a,b,p)=>{
   if(a===b)return
   if(a&&b&&typeof a==='object'&&typeof b==='object'&&Array.isArray(a)===Array.isArray(b)){
     for(const k of new Set([...Object.keys(a),...Object.keys(b)])){
       if(/[.]/.test(k)||k==='')throw TypeError('Ambiguous field name')
       if(!own(a,k)||!own(b,k))throw Error('Parameter set changed')
       visit(a[k],b[k],p?p+'.'+k:k)
     }
   }else{
     if(typeof a!==typeof b||!['boolean','number','string'].includes(typeof a))
       throw Error('Expected two scalar values of the same type')
     changes.push({path:p,before:a,after:b})
   }
 }
 visit(before,after,'')
 if(changes.length!==1||changes[0].path!==path)throw Error('Expected exactly one change at '+path)
 return changes[0]
}

// Packed, top-left RGB or opaque RGBA. maxBytes bounds resident pixels.
// Keep a bounded digest ledger across LRU eviction until clear() ends the session.
export function referenceCache(maxBytes=64*1024**2){
 if(!Number.isSafeInteger(maxBytes)||maxBytes<1)throw RangeError('Invalid reference budget')
 let size=0,hits=0,misses=0
 const items=new Map(),digests=new Map()
 // Small Buffer.from() copies can share a pool. A caller viewing the entire
 // backing buffer must never see (or modify) private reference bytes.
 const copy=b=>{
   const pixels=Buffer.allocUnsafeSlow(b.length)
   pixels.set(b)
   return pixels
 }
 return {
   get(input){
     const key=fixedFrameKey(input),b=items.get(key)
     if(!b){misses++;return null}
     hits++;items.delete(key);items.set(key,b)
     return copy(b)
   },
   put(input,b){
     const key=fixedFrameKey(input)
     const channels=Buffer.isBuffer(b)?b.length/(input.width*input.height):0
     if(channels!==3&&channels!==4)throw Error('Mismatched pixel count')
     if(b.length>maxBytes)throw RangeError('Reference exceeds memory budget')
     if(!digests.has(key)&&digests.size>=65536)throw RangeError('Reference session limit reached')
     const pixels=copy(b)
     if(channels===4)for(let i=3;i<pixels.length;i+=4){
       if(pixels[i]!==255)throw Error('Expected opaque RGBA pixels')
     }
     const digest=sha(pixels)
     if(digests.has(key)&&digests.get(key)!==digest)throw Error('Conflicting pixels for an existing reference')
     if(items.has(key))return key
     while(size+b.length>maxBytes){
       const oldest=items.keys().next().value
       size-=items.get(oldest).length;items.delete(oldest)
     }
     digests.set(key,digest)
     items.set(key,pixels);size+=pixels.length
     return key
   },
   stats:()=>({entries:items.size,bytes:size,hits,misses,capacity:maxBytes}),
   clear(){items.clear();digests.clear();size=0}
 }
}

export function probeTools({python='python',ffmpeg='ffmpeg'}={}){
 const probe=(exe,args,re)=>{
   const r=spawnSync(exe,args,{encoding:'utf8',timeout:7500,shell:false,windowsHide:true,maxBuffer:2**20})
   return r.status===0?(r.stdout+'\n'+r.stderr).match(re)?.[1]||'unknown':null
 }
 return {node:process.versions.node,python:probe(python,['--version'],/Python\s+([\d.]+)/),
   ffmpeg:probe(ffmpeg,['-version'],/ffmpeg version\s+([^\s]+)/)}
}
export function budgetSummary({workDir,width,height,frames,modelBytes,bytesPerFrame,reserveBytes}){
 const {hardware,requiredBytes,freeDiskBytes,estimatedWorkingBytes,recommendedHeavyJobs,fits}=
    planRender({workDir,width,height,frames,modelBytes,bytesPerFrame,reserveBytes})
 // fits is the disk check. Host working memory is an estimate and says
 // nothing about video memory. Free RAM can include transient pressure.
 const exceedsTotal=estimatedWorkingBytes>hardware.totalMemoryBytes
 const memoryWarning=exceedsTotal?'exceeds-total-ram':
   estimatedWorkingBytes>hardware.freeMemoryBytes?'exceeds-free-ram':null
 return {hardware,requiredBytes,freeDiskBytes,estimatedWorkingBytes,
   recommendedHeavyJobs:exceedsTotal?0:recommendedHeavyJobs,fits,memoryWarning}
}
export async function withReviewBudget(spec,job,options){
 if(typeof job!=='function')throw TypeError('Expected review callback')
 // Lock and budget the same request even if the caller edits its queued job.
 const request={...spec}
 if(!text(request.workDir))throw TypeError('Provide a workDir path')
 request.workDir=resolve(request.workDir)
 return withRenderSlot(request.workDir,async()=>{
   const budget=budgetSummary(request)
   if(!budget.fits)throw Error('Insufficient free space for this review')
   if(budget.memoryWarning==='exceeds-total-ram')
     throw Object.assign(Error('Estimated working set exceeds total system RAM'),{code:'ERR_RENDER_MEMORY'})
   return job(budget)
 },options)
}

// A local [first,last] frame window includes the failing frame. Its neighbours
// may be indices or snapshots. Cross-path comparisons provide two snapshots
// of the same frame instead. The caller selects the first chronological failure.
// Unknown coverage stays explicit even when the covered assertions pass.
function checkFailure(failure,metrics){
 if(!record(failure)||!['frame','object','rule','range','before','after'].every(k=>own(failure,k)))
   throw Error('Incomplete failure context')
 const {frame,object,rule,range,before,after}=failure
 const index=n=>Number.isSafeInteger(n)&&n>=0
 if(!index(frame)||!text(object)||!text(rule)||!Array.isArray(range)||range.length!==2||
    !range.every(index)||range[0]>frame||range[1]<frame)throw Error('Invalid failure context')
 const snapshot=x=>record(x)&&own(x,'frame')&&index(x.frame)&&Object.keys(x).length>1
 if(snapshot(before)&&snapshot(after)&&before.frame===frame&&after.frame===frame)return
 const adjacent=(x,n,boundary)=>frame===boundary?x===null:
   x===n||snapshot(x)&&x.frame===n
 if(!adjacent(before,frame-1,range[0])||!adjacent(after,frame+1,range[1])||
    (before===null&&after===null&&metrics.frames!==1))throw Error('Invalid neighbouring frames')
}
export function reviewReport({subject,expected,protectedScope,metrics,firstFailure=null,uncovered=[],retest=null}){
 if(!text(subject)||!text(expected)||!Array.isArray(protectedScope)||!protectedScope.length||
    !record(metrics)||!Object.keys(metrics).length||!Array.isArray(uncovered))throw Error('Incomplete review')
 const report=JSON.parse(json({schema:1,subject,expected,protectedScope,ok:firstFailure===null,
   metrics,firstFailure,uncovered,retest}))
 if(!report.protectedScope.every(text))throw Error('Expected named protected scope')
 if(report.firstFailure!==null)checkFailure(report.firstFailure,report.metrics)
 return report
}

export function assertFrameState(reference,actual,tolerance=1e-6){
 if(!Number.isFinite(tolerance)||tolerance<0)throw RangeError('Invalid tolerance')
 const different=[]
 const walk=(a,b,key)=>{
   if(a===b)return
   if(typeof a==='number'&&typeof b==='number'&&Math.abs(a-b)<=tolerance)return
   if(a&&b&&typeof a==='object'&&typeof b==='object'&&Array.isArray(a)===Array.isArray(b)){
     for(const k of new Set([...Object.keys(a),...Object.keys(b)])){
       if(!own(a,k)||!own(b,k))different.push(key+'.'+k)
       else walk(a[k],b[k],key?key+'.'+k:k)
     }
   }else different.push(key)
 }
 json(reference);json(actual);walk(reference,actual,'')
 return {ok:!different.length,different}
}

// Serializable browser helpers. Install only in an isolated test context.
// Never randomize the reference on every navigation.
export function initSeed(seed){
 if(!Number.isInteger(seed)||seed<0||seed>4294967295)throw Error('Bad seed')
 let z=seed>>>0
 Math.random=()=>{z=(Math.imul(z,1664525)+1013904223)>>>0;return z/4294967296}
}

export function describeWebGL(gl){
 if(!gl||gl.isContextLost())throw Error('No usable WebGL context')
 const debug=gl.getExtension('WEBGL_debug_renderer_info')
 const label=gl.getParameter(debug?debug.UNMASKED_RENDERER_WEBGL:gl.RENDERER)
 const renderer=typeof label==='string'&&label.trim()||'unknown'
 const software=/swiftshader|llvmpipe|lavapipe|softpipe|swrast|software (?:rasterizer|renderer|rendering|device)|microsoft basic render|gdi generic|\bwarp\b/i.test(renderer)
 // Privacy modes may expose the extension while withholding the device.
 // A generic API string alone cannot establish hardware acceleration.
 const hidden=/\b(?:unknown|redacted|masked|hidden|blocked|unavailable|anonymized|not available|not provided|not disclosed|generic (?:gpu|renderer|device))\b/i.test(renderer)||
   /^(?:n\/?a|none|null|undefined|other|generic|private|angle|webkit|mozilla|chromium|(?:webkit )?webgl(?: [\d.]+| renderer)?|opengl(?: es)?(?: [\d.]+)?)$/i.test(renderer)
 const unmasked=!!debug&&!hidden
 return {renderer,vendor:gl.getParameter(debug?debug.UNMASKED_VENDOR_WEBGL:gl.VENDOR),
   version:gl.getParameter(gl.VERSION),shader:gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
   software:software?true:unmasked?false:null,
   unmasked,maxTexture:gl.getParameter(gl.MAX_TEXTURE_SIZE),maxRenderbuffer:gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
   maxSamples:gl.MAX_SAMPLES?gl.getParameter(gl.MAX_SAMPLES):0}
}
