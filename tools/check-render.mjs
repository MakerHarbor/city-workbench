// Local JSON in, one JSON result out. No job or executable comes from input.
import {createReadStream} from 'node:fs'
import {stat} from 'node:fs/promises'
import {scoutFrames} from '../lib/frame-scout.mjs'
import {checkPanel} from '../lib/panel-check.mjs'
import {probeTools,budgetSummary,reviewReport} from '../lib/render-review.mjs'
import {viewOrder} from '../lib/view-order.mjs'

const maxBytes=8*1024**2
const fields={
  scout:['samples','options'],
  panel:['object','grid','frames','locked','thresholds','requireVisibility'],
  plan:['frames','selected','all','warmup','cuts'],
  report:['subject','expected','protectedScope','metrics','firstFailure','uncovered','retest']
}
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)
class InputError extends Error{}
function requireInput(ok,code='invalid-input'){
  if(!ok)throw new InputError(code)
}
function only(x,keys){
  requireInput(record(x)&&Object.keys(x).every(k=>keys.includes(k)))
}

async function readInput(source){
  let stream
  if(source==='-')stream=process.stdin
  else{
    const file=await stat(source)
    requireInput(file.isFile(),'input-unreadable')
    requireInput(file.size<=maxBytes,'input-too-large')
    stream=createReadStream(source)
  }
  const chunks=[]
  let size=0
  for await(const chunk of stream){
    size+=chunk.length
    requireInput(size<=maxBytes,'input-too-large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks,size)
}

function parse(bytes){
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  // Bound nesting and allocation before parsing. Count property separators
  // outside strings so duplicate keys (including escaped aliases) cannot
  // silently overwrite a limit or selection in JSON.parse.
  let quoted=false,keys=0,depth=0,items=0
  for(let i=0;i<text.length;i++){
    const ch=text[i]
    if(quoted&&ch==='\\'){i++;continue}
    if(ch==='"'){quoted=!quoted;continue}
    if(quoted)continue
    if(ch===':')keys++
    if(ch==='{'||ch==='['){depth++;items++}
    if(ch==='}'||ch===']')depth--
    if(ch===',')items++
    requireInput(depth<=32&&items<=1000000,'input-too-large')
  }
  const data=JSON.parse(text,(k,v)=>{
    if(record(v))keys-=Object.keys(v).length
    if(typeof v==='number')requireInput(Number.isFinite(v),'invalid-json')
    return v
  })
  requireInput(keys===0,'invalid-json')
  return data
}

function probe(args){
  const limits={'--width':32768,'--height':32768,'--frames':1000000}
  const spec={workDir:process.cwd()}
  requireInput(args.length===6,'invalid-arguments')
  for(let i=0;i<args.length;i+=2){
    const key=args[i],value=args[i+1]
    requireInput(Object.hasOwn(limits,key)&&!Object.hasOwn(spec,key.slice(2))&&
      /^[1-9]\d*$/.test(value)&&Number(value)<=limits[key],'invalid-arguments')
    spec[key.slice(2)]=Number(value)
  }
  const budget=budgetSummary(spec),tools=probeTools()
  // Optional tool availability is reported independently of disk capacity.
  return {ok:budget.fits,tools,budget,gpu:null,uncovered:['GPU not measured']}
}

// Bad measurements belong in the normal rule report. Reject other data
// types before a malformed private string can become a before/after value.
function sampleTypes(sample){
  requireInput(record(sample))
  for(const key of ['frame','focal','lod']){
    requireInput(sample[key]===undefined||Number.isFinite(sample[key]))
  }
  for(const key of ['position','quaternion','scale']){
    const v=sample[key]
    requireInput(v===undefined||Array.isArray(v)&&v.every(Number.isFinite))
  }
  requireInput(sample.visible===undefined||typeof sample.visible==='boolean')
}

function check(command,input){
  only(input,fields[command])
  if(command==='scout'){
    // The spatial callback belongs to a trusted JS caller, never a file.
    if(input.options!==undefined)only(input.options,['cuts','limits','allow'])
    requireInput(Array.isArray(input.samples))
    for(const sample of input.samples){
      sampleTypes(sample)
      if(sample.objects===undefined)continue
      requireInput(record(sample.objects))
      for(const object of Object.values(sample.objects))sampleTypes(object)
    }
    return scoutFrames(input.samples,input.options)
  }
  if(command==='panel'){
    requireInput(input.requireVisibility===undefined||typeof input.requireVisibility==='boolean')
    requireInput(input.thresholds===undefined||record(input.thresholds))
    requireInput(Array.isArray(input.frames))
    for(const f of input.frames){
      requireInput(record(f)&&(f.points==null||Array.isArray(f.points)))
      if(f.visibility!=null)requireInput(record(f.visibility)&&
        (f.visibility.tested===undefined||Number.isFinite(f.visibility.tested)))
    }
    const result=checkPanel(input)
    return {ok:result.pass,...result}
  }
  if(command==='plan')return {ok:true,...viewOrder(input)}
  return reviewReport(input)
}

async function main([command,...args]){
  if(command==='probe')return probe(args)
  requireInput(Object.hasOwn(fields,command)&&args.length===1&&
    (args[0]==='-'||args[0].trim()&&!args[0].startsWith('-')),'invalid-arguments')
  let bytes,input
  try{bytes=await readInput(args[0])}
  catch(e){throw e instanceof InputError?e:new InputError('input-unreadable')}
  try{input=parse(bytes)}
  catch(e){throw e instanceof InputError?e:new InputError('invalid-json')}
  try{return check(command,input)}
  catch{throw new InputError('invalid-input')}
}

try{
  const result=await main(process.argv.slice(2))
  process.stdout.write(JSON.stringify(result)+'\n')
  process.exitCode=result.ok?0:1
}catch(e){
  // Native file/JSON errors and library validation messages may include
  // private paths, field names or snippets. Never forward those diagnostics.
  const input=e instanceof InputError
  process.stdout.write(JSON.stringify({ok:false,error:input?e.message:'check-failed'})+'\n')
  process.exitCode=input?2:1
}
