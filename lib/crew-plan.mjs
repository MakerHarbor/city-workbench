// A pure planner. The caller observes workers, hashes files and persists the
// returned ledger. Scheduling a role does not start an agent or reserve a GPU.
import {digestReview as digest} from './render-review.mjs'

const own=(o,k)=>Object.hasOwn(o,k)
const record=o=>o!==null&&typeof o==='object'&&!Array.isArray(o)
const fold=s=>s.normalize('NFC').toLowerCase()
const compare=(a,b)=>a<b?-1:a>b?1:0
const roles=['research','build','assemble','review']
const states=['ready','blocked','running','submitted','accepted']
const active=s=>s==='running'||s==='submitted'||s==='accepted'
function requireThat(ok,message){
 if(!ok)throw Error(message)
}
function fields(o,keys,name){
 requireThat(record(o)&&Object.keys(o).every(k=>keys.includes(k)),'Invalid '+name+' fields')
}
function name(x,label){
 requireThat(typeof x==='string'&&x.length&&x===x.trim()&&!/[\x00-\x1f\x7f]/.test(x)&&
  !['prototype','constructor','__proto__'].includes(fold(x)),'Invalid '+label)
 return x
}
function uint32(x){
 requireThat(Number.isSafeInteger(x)&&x>=0&&x<=0xffffffff,'Expected uint32 seed')
 return x
}
function hash(x){
 requireThat(typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),'Expected SHA-256 content hash')
 return x
}
function hashes(input){
 requireThat(record(input),'Expected named input hashes')
 for(const [k,v] of Object.entries(input)){name(k,'input name');hash(v)}
 return input
}
function list(xs,label,parse=name){
 requireThat(Array.isArray(xs),'Expected '+label+' list')
 const items=xs.map(x=>parse(x,label)).sort()
 requireThat(new Set(items.map(fold)).size===items.length,'Duplicate '+label)
 return items
}

// These are lexical ownership scopes, not permission to open a file. The
// adapter must also confine resolved paths and reject links escaping its root.
function relative(x){
 const path=name(x,'write path').replaceAll('\\','/').replace(/\/$/,'').normalize('NFC')
 requireThat(path.split('/').every(part=>part&&part!=='.'&&part!=='..'&&
  !/[<>:"|?*]|[ .]$/.test(part)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)),
  'Use relative paths without aliases, wildcards or traversal')
 return path
}
function overlap(a,b){
 return a===b||a.startsWith(b+'/')||b.startsWith(a+'/')
}
function replacement(r){
 fields(r,['id','from','checks'],'replacement')
 name(r.id,'replacement id');name(r.from,'previous task')
 const kinds=['mesh','collision','reflection']
 fields(r.checks,kinds,'replacement checks')
 for(const kind of kinds){
  const check=r.checks[kind]
  if(Array.isArray(check)){
   requireThat(list(check,'replacement check').length,'Empty replacement check')
  }else{
   fields(check,['na'],'replacement exemption')
   name(check.na,'replacement exemption reason')
  }
 }
 return r
}

export function seedFor(seed,block,object,pass){
 const key=[uint32(seed),name(block,'block'),name(object,'object'),name(pass,'pass')]
 return Number.parseInt(digest(key).slice(0,8),16)
}

function normalizeTask(task){
 fields(task,['id','owner','role','layer','block','object','pass','seed','writes','ids',
  'dependsOn','inputs','replaces','variant'],'task')
 const t={role:'build',layer:0,block:'scene',object:task.id,pass:task.id,
  writes:[],ids:[],dependsOn:[],inputs:{},replaces:[],...task}
 for(const k of ['id','owner','block','object','pass'])name(t[k],k)
 requireThat(roles.includes(t.role),'Unknown role')
 requireThat(Number.isSafeInteger(t.layer)&&t.layer>=0,'Invalid layer')
 if(own(t,'seed'))uint32(t.seed)
 if(own(t,'variant'))name(t.variant,'variant')
 t.writes=list(t.writes,'write path',relative)
 t.ids=list(t.ids,'object id')
 t.dependsOn=list(t.dependsOn,'dependency')
 hashes(t.inputs)
 requireThat(Array.isArray(t.replaces),'Expected replacement list')
 t.replaces=t.replaces.map(replacement).sort((a,b)=>compare(a.id,b.id))
 requireThat(t.replaces.every(r=>t.ids.includes(r.id)&&t.dependsOn.includes(r.from))&&
  new Set(t.replaces.map(r=>r.id)).size===t.replaces.length,'Replacement requires object and direct dependency')
 if(t.role==='assemble'||t.role==='review')requireThat(t.dependsOn.length,'Missing dependency for '+t.role)
 if(t.role==='build'||t.role==='assemble')requireThat(t.writes.length,'Missing write scope')
 else requireThat(!t.ids.length,'Research and review cannot own scene IDs')
 return t
}

function checkGraph(tasks){
 const byId=new Map(tasks.map(t=>[t.id,t]))
 const owners=new Set(tasks.filter(t=>t.role==='assemble').map(t=>fold(t.owner)))
 const done=new Set(),visiting=new Set()
 function visit(id){
  requireThat(byId.has(id),'Unknown dependency')
  requireThat(!visiting.has(id),'Dependency cycle')
  if(done.has(id))return
  visiting.add(id)
  for(const dependency of byId.get(id).dependsOn)visit(dependency)
  visiting.delete(id);done.add(id)
 }
 for(const t of tasks)visit(t.id)
 const ancestors=new Map()
 for(const t of tasks){
  const prior=new Set()
  for(const dep of t.dependsOn){
   const parent=byId.get(dep)
   requireThat(parent.layer<t.layer,'Dependencies must be in earlier layers')
   prior.add(fold(parent.owner))
   for(const owner of ancestors.get(dep))prior.add(owner)
  }
  if(t.role==='review')requireThat(!owners.has(fold(t.owner))&&!prior.has(fold(t.owner)),
   'Review must be independent of assembly and its contributors')
  ancestors.set(t.id,prior)
 }
}

export function validateCrew(plan){
 digest(plan) // reject non-JSON, sparse lists, getters and cycles before cloning
 fields(plan,['version','seed','protected','tasks'],'plan')
 const p={version:1,protected:{},...structuredClone(plan)}
 requireThat(p.version===1&&Array.isArray(p.tasks)&&p.tasks.length,'Invalid crew plan')
 uint32(p.seed)
 fields(p.protected,['paths','ids'],'protected')
 p.protected={paths:[],ids:[],...p.protected}
 p.protected.paths=list(p.protected.paths,'protected path',relative)
 p.protected.ids=list(p.protected.ids,'protected id')
 p.tasks=p.tasks.map(normalizeTask).sort((a,b)=>a.layer-b.layer||compare(a.id,b.id))
 list(p.tasks.map(t=>t.id),'task id')
 checkGraph(p.tasks)
 const protectedIds=new Set(p.protected.ids.map(fold))
 const scopes=p.protected.paths.map(fold),heads=new Map()
 for(const t of p.tasks){
  for(const path of t.writes.map(fold)){
   requireThat(!scopes.some(other=>overlap(other,path)),'Overlapping or protected write path')
   scopes.push(path)
  }
  for(const id of t.ids){
   const key=fold(id),prev=heads.get(key),r=t.replaces.find(v=>v.id===id)
   requireThat(!protectedIds.has(key),'Protected object id')
   // A replacement consumes the current head, never an unselected sibling.
   requireThat(prev?prev.id===id&&r?.from===prev.task:!r,'Object id conflict or missing replacement head')
   const variants=prev?.variants??new Set()
   if(t.variant){
    requireThat(!variants.has(fold(t.variant)),'Duplicate object variant')
    variants.add(fold(t.variant))
   }
   heads.set(key,{id,task:t.id,variants})
  }
 }
 return p
}

function checkEvidence(e,output){
 fields(e,['samples','passed','sha256'],'evidence')
 requireThat(record(e)&&e.passed===true&&Number.isSafeInteger(e.samples)&&e.samples>0,
  'Acceptance needs passing evidence and positive sample count')
 requireThat(hash(e.sha256)!==output,'Evidence must differ from the submitted output')
}
function append(ledger,row,event){
 ledger.history.push({seq:ledger.history.length+1,id:row.id,key:row.key,attempt:row.attempt,...event})
}
// An external reader can sign off a submission. Contributors cannot sign
// off an assembly or review that contains their own upstream work.
function independent(tasks,id,actor){
 const owner=fold(actor),contributors=upstream(tasks,id)
 return !tasks.some(t=>contributors.has(t.id)&&fold(t.owner)===owner)
}
function mayReturn(row,actor){
 return row&&(row.owner===actor||row.status==='accepted'&&row.reviewer===actor)
}
const historyFields={
 start:['actor'],submit:['actor','output'],accept:['actor','evidence'],
 resume:['actor','reason'],fail:['actor','reason','reportedBy'],invalidate:['reason']
}
function readLedger(input){
 digest(input)
 fields(input,['version','tasks','history'],'ledger')
 if(!Object.keys(input).length)return {version:1,tasks:{},history:[]}
 const l=structuredClone(input)
 requireThat(l.version===1&&record(l.tasks)&&Array.isArray(l.history),'Malformed ledger')
 // An accepted flag by itself is not proof of work. Check the transitions
 // against the stored current attempt after a JSON round trip.
 const trace=new Map(),attempts=new Map()
 for(const [i,h] of l.history.entries()){
  requireThat(record(h)&&h.seq===i+1,'Broken crew history')
  requireThat(typeof h.type==='string'&&own(historyFields,h.type),'Unknown history entry')
  fields(h,['seq','id','key','attempt','type',...historyFields[h.type]],'history')
  name(h.id,'history id');hash(h.key)
  const previous=trace.get(h.id)
  const attempt=(attempts.get(h.id)??0)+(h.type==='start'?1:0)
  requireThat(h.attempt===attempt,'Inconsistent attempt history')
  attempts.set(h.id,attempt)
  if(h.type==='start'){
   requireThat(!previous,'Repeated start')
   trace.set(h.id,{status:'running',owner:name(h.actor,'owner'),key:h.key,attempt:h.attempt})
  }else if(h.type==='submit'||h.type==='accept'){
   requireThat(previous?.key===h.key&&previous.attempt===h.attempt,'Stale history entry')
   if(h.type==='submit'){
    requireThat(previous.status==='running'&&previous.owner===h.actor,'Invalid submission history')
    previous.status='submitted';previous.output=hash(h.output)
   }else{
    requireThat(previous.status==='submitted'&&fold(previous.owner)!==fold(name(h.actor,'reviewer')),
     'Invalid acceptance history')
    checkEvidence(h.evidence,previous.output)
    previous.status='accepted';previous.evidence=h.evidence;previous.reviewer=h.actor
   }
  }else{
   name(h.reason,'history reason')
   // A blocked task can be invalidated without having been started.
   // A resume or a failure must refer to a real, still-current attempt.
   if(previous)requireThat(previous.key===h.key,'Stale history entry')
   if(h.type==='invalidate'){
    requireThat(['removed','output','dependency','contract'].includes(h.reason),'Invalid invalidation history')
   }else if(h.type==='resume'){
    requireThat(previous?.status==='running'&&h.actor===previous.owner,'Invalid recovery history')
   }else{
    const reporter=own(h,'reportedBy')?trace.get(name(h.reportedBy,'reporting task')):previous
    requireThat(previous&&mayReturn(reporter,h.actor),'Invalid failure history')
   }
   trace.delete(h.id)
  }
 }
 for(const [id,r] of Object.entries(l.tasks)){
  requireThat(record(r)&&id===r.id&&states.includes(r.status)&&r.attempt===(attempts.get(id)??0),
   'Invalid ledger task')
  fields(r,['id','owner','role','layer','seed','inputs','declared','contract','key','waitingFor','attempt','status',
   ...(r.status==='blocked'?['busyWith']:[]),...(['submitted','accepted'].includes(r.status)?['output']:[]),
   ...(r.status==='accepted'?['evidence','reviewer']:[])],'ledger task')
  hash(r.key);hash(r.contract);hash(r.declared);hashes(r.inputs)
  const step=trace.get(id)
  if(step){
   requireThat(Object.keys(step).every(k=>own(r,k)&&digest([r[k]])===digest([step[k]])),
    'Inconsistent task history')
   trace.delete(id)
  }else requireThat(!active(r.status),'Missing task history')
 }
 requireThat(!trace.size,'Incomplete task ledger')
 return l
}

function reconcile(p,l,snapshot){
 digest(snapshot)
 fields(snapshot,['inputs','activeAgents','staleOutputs'],'snapshot')
 const supplied=snapshot.inputs??{},stale=new Set(list(snapshot.staleOutputs??[],'stale output'))
 const ids=new Set(p.tasks.map(t=>t.id))
 requireThat(record(supplied)&&[...Object.keys(supplied),...stale].every(id=>ids.has(id)),'Unknown snapshot task')
 const observedRunning=own(snapshot,'activeAgents')?list(snapshot.activeAgents,'observed agent').length:null
 const previous=l.tasks,invalidated=[],rows=new Map()
 // An ID removed and later restored can have exactly the same input key.
 // Never reuse its old attempt number for another worker.
 const attempts=new Map()
 for(const h of l.history)if(h.type==='start')attempts.set(h.id,h.attempt)
 const invalidate=(row,reason)=>{
  append(l,row,{type:'invalidate',reason})
  invalidated.push(row.id);stale.add(row.id)
 }
 for(const old of Object.values(previous))if(!ids.has(old.id))invalidate(old,'removed')
 for(const t of p.tasks){
  const id=t.id,old=own(previous,id)?previous[id]:undefined
  const declared=digest(t.inputs)
  // Retain the observed snapshot for subsequent events. A new manifest
  // replaces it when the declared source hashes change.
  const inputs=own(supplied,id)?structuredClone(hashes(supplied[id])):
   old?.declared===declared?old.inputs:t.inputs
  requireThat(Object.keys(t.inputs).every(k=>own(inputs,k)),'Incomplete input snapshot')
  const parents=t.dependsOn.map(dep=>rows.get(dep))
  const waitingFor=parents.filter(r=>r.status!=='accepted').map(r=>r.id)
  const master=t.seed??p.seed,seed=seedFor(master,t.block,t.object,t.pass)
  const contract=digest({version:p.version,protected:p.protected,master,task:{...t,inputs},
   parents:parents.map(r=>r.contract)})
  const key=digest({contract,parents:parents.map(r=>r.status==='accepted'?[r.key,r.output]:null)})
  const reason=stale.has(id)?'output':t.dependsOn.some(dep=>stale.has(dep))?'dependency':
   old&&(old.contract!==contract||old.status==='accepted'&&!independent(p.tasks,id,old.reviewer))?'contract':
   old&&active(old.status)&&(old.key!==key||waitingFor.length)?'dependency':null
  if(old&&reason)invalidate(old,reason)
  const row={id,owner:t.owner,role:t.role,layer:t.layer,seed,inputs,declared,contract,key,waitingFor,
   attempt:attempts.get(id)??0,status:waitingFor.length?'blocked':'ready'}
  if(old&&!reason&&active(old.status)){
   requireThat(old.owner===t.owner,'Inconsistent assigned owner')
   row.status=old.status
   if(row.status!=='running')row.output=old.output
   if(row.status==='accepted'){row.evidence=old.evidence;row.reviewer=old.reviewer}
  }
  rows.set(id,row)
 }
 const assigned=new Map()
 for(const r of rows.values())if(r.status==='running'){
  requireThat(!assigned.has(fold(r.owner)),'Owner has overlapping assignments')
  assigned.set(fold(r.owner),r.id)
 }
 for(const r of rows.values())if(r.status==='ready'&&assigned.has(fold(r.owner))){
  r.status='blocked';r.busyWith=assigned.get(fold(r.owner))
 }
 l.tasks=Object.fromEntries(rows)
 const groups=Object.fromEntries(states.map(s=>[s,[]]))
 for(const r of rows.values())groups[r.status].push(r.id)
 return {ledger:l,tasks:l.tasks,...groups,invalidated,
  roleCount:new Set(p.tasks.map(t=>t.role)).size,ownerCount:new Set(p.tasks.map(t=>fold(t.owner))).size,
  observedRunning}
}

export function planCrew(plan,ledger={},snapshot={}){
 return reconcile(validateCrew(plan),readLedger(ledger),snapshot)
}

function upstream(tasks,id){
 const parents=new Set([id])
 for(let i=tasks.length-1;i>=0;i--){
  if(parents.has(tasks[i].id))for(const dep of tasks[i].dependsOn)parents.add(dep)
 }
 return parents
}

// Return a new ledger. Persist only after a successful transition. Pass the
// key and attempt when coordinating a delayed submission or retry.
export function advanceCrew(plan,ledger,event){
 digest(event)
 const options={start:[],submit:['output'],accept:['evidence'],fail:['reason','target'],resume:['reason']}
 requireThat(record(event)&&typeof event.type==='string'&&own(options,event.type),'Unknown crew event')
 fields(event,['type','id','actor','key','attempt','snapshot',...options[event.type]],'event')
 const p=validateCrew(plan),{type,id,actor}=event
 const {ledger:l}=reconcile(p,readLedger(ledger),event.snapshot??{})
 requireThat(own(l.tasks,name(id,'task id')),'Unknown task')
 name(actor,'actor')
 const row=l.tasks[id],ownTask=actor===row.owner
 requireThat((!own(event,'key')||event.key===row.key)&&(!own(event,'attempt')||event.attempt===row.attempt),
  'Stale task key or attempt')
 const log={type,actor}
 if(type==='start'){
  requireThat(row.status==='ready'&&ownTask,'Start requires a ready task and its owner')
  row.attempt++;row.status='running'
 }else if(type==='submit'){
  requireThat(row.status==='running'&&ownTask,'Only the running owner may submit')
  row.output=log.output=hash(event.output);row.status='submitted'
 }else if(type==='accept'){
  requireThat(row.status==='submitted'&&independent(p.tasks,id,actor),'Independent review required after submission')
  checkEvidence(event.evidence,row.output)
  row.evidence=structuredClone(event.evidence);log.evidence=structuredClone(event.evidence)
  row.reviewer=actor;row.status='accepted'
 }else if(type==='resume'||type==='fail'){
  const reason=name(event.reason,'reason')
  let target=row
  if(type==='resume'){
   requireThat(row.status==='running'&&ownTask&&!own(event,'target'),'Recovery requires the interrupted owner')
  }else{
   requireThat(active(row.status),'Fail requires an active or completed task')
   requireThat(mayReturn(row,actor),'Only the assigned owner or recorded reviewer may return work')
   if(own(event,'target')){
    requireThat(upstream(p.tasks,id).has(event.target),'Failure target is not upstream')
    target=l.tasks[event.target];log.reportedBy=id
   }
  }
  append(l,target,{...log,reason})
  target.status='ready'
  // An interrupted owner had not submitted anything. Nothing downstream
  // could have consumed this attempt.
  if(type==='resume')return reconcile(p,l,{}).ledger
  // Drop the selected attempt and invalidate all transitive consumers even
  // when the repair will eventually reproduce the same bytes.
  const stale=new Set([target.id])
  for(const t of p.tasks)if(t.dependsOn.some(dep=>stale.has(dep))){
   const child=l.tasks[t.id]
   append(l,child,{type:'invalidate',reason:'dependency'})
   child.status='blocked';stale.add(t.id)
  }
  return reconcile(p,l,{}).ledger
 }
 append(l,row,log)
 return reconcile(p,l,{}).ledger
}
