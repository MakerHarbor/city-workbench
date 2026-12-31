// Synchronous CPU checks on ordered samples. Position uses scene units, focal
// uses the supplied lens units, quaternion order is [x,y,z,w]. A sample is
// {frame,position,quaternion,focal,objects?:{id:{position?,quaternion?,scale?,
// visible?,lod?}}}. Object snapshots are complete, keyed by stable IDs.
// cuts holds the first frame number after each cut. An allow entry waives
// one transition only: {frame,object,rule}. Neither skips value validation.
// spatial(sample,previousOrNull) returns [{object,rule,value,range:[min,max]}].
// Use null for an open end. Throw on setup errors rather than report a pass.

const defaults={position:1,rotationDeg:12,focal:4,scale:.25,unitTolerance:.001,
 maxLod:31,lodStep:1,lodHold:2}
const transitions=['positionStep','rotationStep','focalStep','scaleStep','presence','visibility','lodStep','lodHold']
const number=Number.isFinite
const record=v=>v!==null&&typeof v==='object'&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null)
const vector=(v,n)=>Array.isArray(v)&&v.length===n&&Array.from(v).every(number)
const id=v=>typeof v==='string'&&v.trim().length>0
const frameId=v=>Number.isSafeInteger(v)&&v>=0
const safe=v=>Array.isArray(v)?Array.from(v,safe):v===undefined?'missing':
 v===null||number(v)||typeof v==='boolean'||typeof v==='string'?v:
 typeof v==='object'?'invalid object':String(v)
const distance=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]))
function degrees(a,b){
 // Unit quaternions q and -q describe the same orientation.
 const normA=Math.hypot(...a),normB=Math.hypot(...b)
 const sign=a.reduce((s,v,i)=>s+v*b[i],0)<0?-1:1
 const chord=Math.hypot(...a.map((v,i)=>v/normA-sign*b[i]/normB))
 return 4*Math.asin(Math.min(1,chord/2))*180/Math.PI
}

export function scoutFrames(samples,{limits={},cuts=[],allow=[],spatial}={}){
 if(!Array.isArray(samples)||!samples.length)throw TypeError('Expected a nonempty frame sequence')
 if(!record(limits))throw TypeError('Expected limits')
 for(const [k,v] of Object.entries(limits)){
  if(!Object.hasOwn(defaults,k)||!number(v)||v<0||
    (['lodHold','lodStep','maxLod'].includes(k)&&!frameId(v))||k==='unitTolerance'&&v>=1)
   throw RangeError('Invalid scout limit '+k)
 }
 const lim={...defaults,...limits}
 if(!Array.isArray(cuts)||!cuts.every(frameId)||!Array.isArray(allow)||
   !allow.every(a=>record(a)&&frameId(a.frame)&&id(a.object)&&transitions.includes(a.rule))||
   spatial!==undefined&&typeof spatial!=='function')throw TypeError('Invalid scout options')
 const cutsAt=new Set(cuts),waivers=new Set(allow.map(a=>JSON.stringify([a.frame,a.object,a.rule])))
 const gpu=new Set(),changes=new Map(),peaks={},counts=new Map()
 const summary={frames:samples.length,cuts:0,objects:0,transforms:0,visibilitySamples:0,lodSamples:0,
  lodChanges:0,spatialSamples:0,spatialChecks:0,allowed:0,failures:0}
 const objects=new Set(),frames=[],uncovered=[]
 let previous=null,previousSpatial=null,last=new Map(),lastProbes=new Map(),firstFailure=null,idx=0,frame=0
 function review(i=idx){for(const n of [i-1,i,i+1])if(n>=0&&n<samples.length)gpu.add(n)}
 function fail(object,rule,range,before,after,value){
  const detail={frame,object,rule,range,before:safe(before),after:safe(after)}
  if(value!==undefined)detail.value=safe(value)
  firstFailure??=detail
  counts.set(rule,(counts.get(rule)||0)+1)
  summary.failures++
  review()
 }
 function transition(object,rule,range,before,after,value){
  if(waivers.has(JSON.stringify([frame,object,rule]))){summary.allowed++;review();return}
  fail(object,rule,range,before,after,value)
 }
 function step(object,rule,a,b,v,limit){
  const key=(object==='camera'?'camera.':'object.')+rule
  if(!peaks[key]||v>peaks[key].value)peaks[key]={frame,object,value:v,index:idx}
  if(!number(v)||v>limit)transition(object,rule,[0,limit],a,b,v)
 }
 function check(object,obj,old){
  const camera=object==='camera',current={}
  for(const key of ['position','quaternion','scale']){
   if(camera&&key==='scale')continue
   const v=obj[key],prior=old?.[key],n=key==='quaternion'?4:3
   if(!camera&&v===undefined&&prior===undefined)continue
   if(!vector(v,n)){fail(object,key,'finite['+n+']',prior,v);continue}
   if(key==='quaternion'&&Math.abs(Math.hypot(...v)-1)>lim.unitTolerance){
    fail(object,'quaternionNorm',[1-lim.unitTolerance,1+lim.unitTolerance],prior,v,Math.hypot(...v))
    continue
   }
   current[key]=v
   if(prior){
    if(key==='quaternion')step(object,'rotationStep',prior,v,degrees(prior,v),lim.rotationDeg)
    else step(object,key+'Step',prior,v,distance(prior,v),lim[key])
   }
  }
  if(camera){
   const f=obj.focal
   if(!number(f)||f<=0)fail(object,'focal','finite > 0',old?.focal,f)
   else{
    current.focal=f
    if(old?.focal!==undefined)step(object,'focalStep',old.focal,f,Math.abs(f-old.focal),lim.focal)
   }
   return current
  }
  if(current.position||current.scale||current.quaternion)summary.transforms++
  const {visible,lod}=obj
  if(visible!==undefined||old?.visible!==undefined){
   if(typeof visible!=='boolean')fail(object,'visible','boolean',old?.visible,visible)
   else{
    summary.visibilitySamples++
    current.visible=visible
    if(old?.visible!==undefined&&visible!==old.visible)transition(object,'visibility',[old.visible],old.visible,visible)
   }
  }
  if(lod!==undefined||old?.lod!==undefined){
   if(!frameId(lod)||lod>lim.maxLod)fail(object,'lod',[0,lim.maxLod],old?.lod,lod)
   else{
    summary.lodSamples++
    current.lod=lod
    if(old?.lod!==undefined){
     step(object,'lodStep',old.lod,lod,Math.abs(lod-old.lod),lim.lodStep)
     if(lod!==old.lod){
      const lastChange=changes.get(object)
      if(lastChange!==undefined&&idx-lastChange<lim.lodHold)
       transition(object,'lodHold',[lim.lodHold,null],old.lod,lod,idx-lastChange)
      changes.set(object,idx)
      summary.lodChanges++
      review()
     }
    }
   }
  }
  return current
 }
 gpu.add(0);gpu.add(samples.length-1)
 for(;idx<samples.length;idx++){
  const sample=samples[idx]??{},priorFrame=previous?.frame
  frame=frameId(sample.frame)?sample.frame:idx
  frames.push(frame)
  const cut=cutsAt.has(frame)
  if(!frameId(sample.frame)||idx&&frameId(priorFrame)&&(frame<=priorFrame||!cut&&frame!==priorFrame+1))
   fail('camera','frame',frameId(priorFrame)?[priorFrame+1,cut?null:priorFrame+1]:'nonnegative integer',priorFrame,sample.frame)
  if(cut){last.clear();changes.clear();lastProbes.clear();previous=previousSpatial=null;summary.cuts++;review()}
  const current=new Map()
  current.set('camera',check('camera',sample,last.get('camera')))
  if(sample.objects!==undefined&&!record(sample.objects))fail('scene','objects','object map',undefined,sample.objects)
  for(const [name,obj] of Object.entries(record(sample.objects)?sample.objects:{})){
   if(!id(name)||name==='camera'||!record(obj)){fail('scene','object','named object',undefined,name);continue}
   objects.add(name)
   if(previous&&!last.has(name))transition(name,'presence',[false],false,true)
   current.set(name,check(name,obj,last.get(name)))
  }
  for(const name of last.keys())if(!current.has(name)){
   changes.delete(name)
   transition(name,'presence',[true],true,false)
  }
  const cam=current.get('camera')
  if(spatial&&cam.position&&cam.quaternion&&cam.focal){
   const probes=spatial(sample,previousSpatial),seen=new Map()
   if(!Array.isArray(probes))throw TypeError('Expected spatial checks at frame '+frame)
   if(probes.length)summary.spatialSamples++
   for(const probe of probes){
    const {object,rule,value,range}=probe??{},key=JSON.stringify([object,rule])
    if(!id(object)||!id(rule)||seen.has(key)||!Array.isArray(range)||range.length!==2||
        !Array.from(range).every(x=>x===null||number(x))||range.every(x=>x===null)||
        range[0]!==null&&range[1]!==null&&range[0]>range[1])throw TypeError('Invalid spatial probe at frame '+frame)
    summary.spatialChecks++
    if(!number(value)||range[0]!==null&&value<range[0]||range[1]!==null&&value>range[1])
     fail(object,rule,range,lastProbes.get(key),value)
    seen.set(key,value)
   }
   lastProbes=seen
   previousSpatial=sample
  }else{lastProbes.clear();previousSpatial=null}
  last=current
  previous=sample
 }
 for(const peak of Object.values(peaks)){if(peak.value>0)gpu.add(peak.index);delete peak.index}
 summary.objects=objects.size
 summary.byRule=Object.fromEntries(counts)
 if(!summary.transforms)uncovered.push('object transforms')
 if(!summary.visibilitySamples)uncovered.push('object visibility')
 if(!summary.lodSamples)uncovered.push('LOD selection')
 if(summary.spatialSamples!==samples.length)uncovered.push('spatial checks missing on '+(samples.length-summary.spatialSamples)+' frames')
 uncovered.push('motion between samples','rendered pixels, lighting, reflections and transparency')
 const gpuFrames=[...new Set([...gpu].map(i=>frames[i]))].sort((a,b)=>a-b)
 return {ok:!firstFailure,summary,peaks,firstFailure,gpuFrames,uncovered}
}
