// Node 20+, offline. Paths come from the local operator. Plans and events
// are JSON data only. All task transitions belong to crew-plan.mjs.
import {closeSync,fstatSync,fsyncSync,lstatSync,openSync,readFileSync,readSync,
  realpathSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import {basename,dirname,join,resolve,sep} from 'node:path'
import {validateCrew,planCrew,advanceCrew} from './crew-plan.mjs'

const usage=[
  'node lib/crew-cli.mjs validate PLAN [--root DIR]',
  'node lib/crew-cli.mjs inspect PLAN [--root DIR] [--ledger STATE]',
  'node lib/crew-cli.mjs sync PLAN --ledger STATE [--root DIR]',
  'node lib/crew-cli.mjs event PLAN --ledger STATE --event JSON_OR_DASH [--root DIR]'
]
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)
class CliError extends Error{}
function requireThat(ok,message){
  if(!ok)throw new CliError(message)
}
function parseArgs([command,plan,...args]){
  const options={command,plan}
  const flags={validate:['root'],inspect:['root','ledger'],sync:['root','ledger'],event:['root','ledger','event']}
  requireThat(Object.hasOwn(flags,command)&&plan&&!plan.startsWith('--'),'invalid-arguments')
  for(let i=0;i<args.length;i+=2){
    const flag=args[i],value=args[i+1],key=flag.slice(2)
    requireThat(flag.startsWith('--')&&flags[command].includes(key)&&value&&!value.startsWith('--')&&
      !Object.hasOwn(options,key),'invalid-arguments')
    options[key]=value
  }
  if(['event','sync'].includes(command))requireThat(options.ledger,'missing-ledger')
  if(command==='event')requireThat(options.event,'missing-event')
  return options
}
function readJSON(file,kind){
  let text
  try{
    if(file!==0)requireThat(statSync(file).isFile(),'invalid-file')
    text=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(file))
  }catch{throw new CliError(kind+'-unreadable')}
  try{
    // Detect duplicate properties, including escaped names, before any
    // hash or actor field can be silently shadowed by the last value.
    let quotes=false,keys=0
    for(let i=0;i<text.length;i++){
      if(quotes&&text[i]==='\\'){i++;continue}
      if(text[i]==='"')quotes=!quotes
      if(!quotes&&text[i]===':')keys++
    }
    const data=JSON.parse(text,(_,v)=>{
      if(object(v))keys-=Object.keys(v).length
      if(typeof v==='number'&&!Number.isFinite(v))throw new Error()
      return v
    })
    requireThat(keys===0,'duplicate-key')
    return data
  }catch{throw new CliError(kind+'-invalid-json')}
}

function maybeStat(file){
  try{return lstatSync(file,{bigint:true})}
  catch(e){if(e.code!=='ENOENT')throw e}
}
const alias=file=>process.platform==='win32'?file.toLowerCase():file
function portable(name){
  requireThat(typeof name==='string'&&!/[\\:<>"|?*\x00-\x1f]/.test(name)&&
    name.split('/').every(part=>part&&part!=='.'&&part!=='..'&&!/[. ]$/.test(part)&&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)),
    'expected-relative-file')
  return name
}
function sameFile(a,b){
  return a&&b&&['dev','ino','size','mtimeNs','ctimeNs'].every(k=>a[k]===b[k])
}

// Stream large local models without copying any evidence into the ledger.
// Reject links and changes mid-read. A missing previous output invalidates
// the task. Missing required inputs fail without touching the existing state.
function fileReader(root,ledger,source){
  const cache=new Map(),buffer=Buffer.allocUnsafe(256*1024)
  const reserved=new Set(ledger?[alias(ledger),alias(ledger+'.lock')]:[])
  const locate=name=>{
    const path=join(root,portable(name))
    requireThat(![...reserved].some(f=>f===alias(path)||f.startsWith(alias(path)+sep)||alias(path).startsWith(f+sep)),
      'ledger-conflict')
    return path
  }
  function inspect(name,missingOK){
    let path=root,info
    for(const part of name.split('/')){
      path=join(path,part)
      info=maybeStat(path)
      if(!info&&missingOK)return null
      requireThat(info&&!info.isSymbolicLink(),'missing-or-linked-file')
    }
    requireThat(info.isFile(),'expected-regular-file')
    return info
  }
  // Validate output bindings before assignment, even when no submission
  // exists yet. An existing link could alias the plan or a protected input.
  function writable(name){
    const file=locate(name)
    requireThat(alias(file)!==alias(source),'plan-conflict')
    const info=inspect(name,true)
    requireThat(!info||info.nlink===1n,'linked-output')
    return alias(file)
  }
  function digest(name,missingOK=false){
    const file=locate(name)
    if(cache.has(file))return cache.get(file).hash
    const info=inspect(name,missingOK)
    if(!info)return null
    const fd=openSync(file,'r'),sha=createHash('sha256')
    try{
      requireThat(sameFile(info,fstatSync(fd,{bigint:true})),'file-changed')
      for(let n;(n=readSync(fd,buffer,0,buffer.length,null))>0;)sha.update(buffer.subarray(0,n))
      requireThat(sameFile(info,fstatSync(fd,{bigint:true})),'file-changed')
    }finally{closeSync(fd)}
    const hash=sha.digest('hex')
    cache.set(file,{hash,info})
    return hash
  }
  function output(task,missingOK=false){
    const entries=[...task.writes].sort().map(name=>[name,digest(name,missingOK)])
    if(entries.some(([,hash])=>hash===null))return null
    if(entries.length===1)return entries[0][1]
    return createHash('sha256').update(JSON.stringify(entries)).digest('hex')
  }
  function verify(){
    for(const [file,{info}] of cache)requireThat(sameFile(info,maybeStat(file)),'file-changed')
  }
  return {locate,writable,digest,output,verify}
}

function bindPlan(raw,files){
  requireThat(object(raw)&&Array.isArray(raw.tasks),'invalid-plan')
  const tasks=raw.tasks.map(row=>{
    requireThat(object(row),'invalid-task')
    const {inputFiles={},...task}=row
    requireThat(object(inputFiles)&&(!Object.hasOwn(task,'inputs')||object(task.inputs)),'invalid-inputs')
    const inputs=Object.entries(inputFiles).map(([key,name])=>{
      requireThat(!Object.hasOwn(task.inputs??{},key),'duplicate-input')
      return [key,files.digest(name)]
    })
    if(inputs.length)task.inputs={...task.inputs,...Object.fromEntries(inputs)}
    return task
  })
  const plan=validateCrew({...raw,tasks})
  for(const path of plan.protected.paths)files.locate(path)
  const producers=new Map(),parents=new Map()
  for(const task of plan.tasks){
    for(const path of task.writes)producers.set(files.writable(path),task.id)
    const deps=new Set(task.dependsOn)
    for(const id of task.dependsOn)for(const ancestor of parents.get(id))deps.add(ancestor)
    parents.set(task.id,deps)
  }
  for(const task of raw.tasks)for(const path of Object.values(task.inputFiles??{})){
    const producer=producers.get(alias(files.locate(path)))
    requireThat(!producer||parents.get(task.id).has(producer),'output-input-conflict')
  }
  return plan
}
function usesOutput(task,sha,files){
  // A multi-file output is a manifest digest. None of the files that
  // contribute to it can serve as its own independent review either.
  return task.writes.length>1&&task.writes.some(name=>files.digest(name)===sha)
}
function readLedger(file){
  const info=file&&maybeStat(file)
  if(!info)return {}
  requireThat(info.isFile()&&!info.isSymbolicLink(),'invalid-ledger-file')
  const ledger=readJSON(file,'ledger')
  requireThat(object(ledger)&&ledger.version===1&&object(ledger.tasks)&&Array.isArray(ledger.history),
    'invalid-ledger')
  return ledger
}
function reconcile(plan,ledger,files){
  // Replace observations retained by a previous caller with the current
  // file contents, even if the declared manifest itself was unchanged.
  const inputs=Object.fromEntries(plan.tasks.map(row=>[row.id,row.inputs]))
  const report=planCrew(plan,ledger,{inputs})
  const staleOutputs=[]
  for(const row of plan.tasks){
    const task=report.tasks[row.id]
    if(row.writes?.length&&['submitted','accepted'].includes(task.status)&&
        (files.output(row,true)!==task.output||
         task.status==='accepted'&&usesOutput(row,task.evidence.sha256,files)))staleOutputs.push(row.id)
  }
  const result=staleOutputs.length?planCrew(plan,ledger,{inputs,staleOutputs}):report
  return {result,staleOutputs}
}

function eventFor(row,before,request,files){
  requireThat(object(request),'invalid-event')
  const {type,expectedKey,expectedAttempt,expectedOutput,outputFile,...fields}=request
  const extra={start:[],submit:['output','outputFile'],accept:['evidence','expectedOutput'],
    fail:['reason','target'],resume:['reason']}
  requireThat(Object.hasOwn(extra,type)&&Object.keys(request).every(k=>
    ['type','id','actor','key','attempt','expectedKey','expectedAttempt',...extra[type]].includes(k)),
    'invalid-event-fields')
  requireThat(row&&before,'unknown-task')
  if(expectedKey!==undefined)requireThat(expectedKey===before.key,'stale-key')
  if(expectedAttempt!==undefined)requireThat(expectedAttempt===before.attempt,'stale-attempt')
  if(expectedOutput!==undefined)requireThat(expectedOutput===before.output,'stale-output')
  if(type==='submit'){
    requireThat(outputFile===undefined||!row.writes?.length,'use-declared-writes')
    const hash=row.writes?.length?files.output(row):
      outputFile!==undefined?files.digest(outputFile):fields.output
    requireThat(fields.output===undefined||fields.output===hash,'output-mismatch')
    fields.output=hash
  }
  if(type==='accept'){
    requireThat(object(fields.evidence)&&Object.keys(fields.evidence).every(k=>
      ['file','sha256','samples','passed'].includes(k)),'invalid-evidence')
    const {file,...proof}=fields.evidence
    if(file!==undefined){
      const digest=files.digest(file)
      requireThat(proof.sha256===undefined||proof.sha256===digest,'evidence-mismatch')
      proof.sha256=digest
    }
    requireThat(!usesOutput(row,proof.sha256,files),'evidence-is-output')
    fields.evidence=proof
  }
  return {type,...fields}
}

// Lock the entire read-modify-write. Renaming alone would let a second
// writer replace the first writer's successful transition. Never steal a lock.
function locked(file,run){
  const lock=file+'.lock'
  let fd
  try{fd=openSync(lock,'wx',0o600)}
  catch(e){if(e.code==='EEXIST')throw new CliError('ledger-busy');throw e}
  try{
    writeFileSync(fd,String(process.pid)+'\n')
    return run()
  }finally{
    closeSync(fd)
    unlinkSync(lock)
  }
}
function save(file,ledger){
  const next=file+'.'+randomUUID()+'.part'
  const fd=openSync(next,'wx',0o600)
  try{
    try{writeFileSync(fd,JSON.stringify(ledger)+'\n');fsyncSync(fd)}
    finally{closeSync(fd)}
    renameSync(next,file)
  }catch(e){
    try{unlinkSync(next)}catch{}
    throw e
  }
}
function run({command,plan,root,ledger,event}){
  const write=command==='sync'||command==='event'
  const source=realpathSync(plan)
  const base=root?realpathSync(root):dirname(source)
  requireThat(statSync(base).isDirectory(),'invalid-root')
  const state=ledger&&join(realpathSync(dirname(resolve(ledger))),portable(basename(ledger)))
  const requests=event&&readJSON(event==='-'?0:event,'event')
  const events=command!=='event'?[]:Array.isArray(requests)?requests:[requests]
  if(command==='event')requireThat(events.length,'empty-events')
  if(state){
    requireThat(alias(source)!==alias(state)&&(!event||event==='-'||
      alias(realpathSync(event))!==alias(state)),'ledger-conflict')
  }
  function execute(){
    const files=fileReader(base,state,source)
    const spec=bindPlan(readJSON(source,'plan'),files)
    const {result,staleOutputs}=reconcile(spec,readLedger(state),files)
    let report=result
    const invalidated=new Set(report.invalidated),cursor=report.ledger.history.length
    for(const request of events){
      const row=spec.tasks.find(task=>task.id===request?.id)
      const change=eventFor(row,report.tasks[row?.id],request,files)
      report=planCrew(spec,advanceCrew(spec,report.ledger,change))
      for(const id of report.invalidated)invalidated.add(id)
    }
    const {ledger:next,...summary}=report
    for(const row of next.history.slice(cursor))if(row.type==='invalidate')invalidated.add(row.id)
    files.verify()
    if(write)save(state,next)
    return {ok:true,command,saved:write,applied:events.length,...summary,
      invalidated:[...invalidated],staleOutputs,historyLength:next.history.length}
  }
  return write?locked(state,execute):execute()
}

try{
  const args=process.argv.slice(2)
  const result=args.length===1&&args[0]==='--help'?{ok:true,usage}:run(parseArgs(args))
  process.stdout.write(JSON.stringify(result)+'\n')
}catch(error){
  // OS messages can contain local absolute paths. Return a stable code.
  const reason=error instanceof CliError?error.message:error.code?'file-access-error':error.message
  process.stdout.write(JSON.stringify({ok:false,error:reason})+'\n')
  process.exitCode=2
}
