import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {validateCrew,planCrew,advanceCrew,seedFor} from '../lib/crew-plan.mjs'

const sha=text=>createHash('sha256').update(text).digest('hex')
const clone=x=>JSON.parse(JSON.stringify(x))
const fixture=()=>({
 version:1,seed:42,protected:{paths:['directed/track.json','frozen'],ids:['base']},
 tasks:[
  {id:'shell',role:'build',layer:0,owner:'a',block:'plaza',object:'hall',pass:'coarse',
   writes:['parts/shell.mjs'],ids:['hall'],inputs:{survey:sha('three views')},variant:'proxy'},
  {id:'shade',role:'build',layer:0,owner:'b',writes:['parts/shade.mjs'],ids:['trees'],seed:0},
  {id:'detail',role:'build',layer:1,owner:'c',dependsOn:['shell'],writes:['parts/detail.mjs'],ids:['hall'],
   variant:'registered',replaces:[{id:'hall',from:'shell',checks:{
    mesh:['retire proxy'],collision:['check headroom'],reflection:{na:'no glass'}}}]},
  {id:'join',role:'assemble',layer:2,owner:'d',dependsOn:['detail','shade'],writes:['local/scene.mjs']},
  {id:'qa',role:'review',layer:3,owner:'e',dependsOn:['join']}
 ]
})
const owner=(p,id)=>p.tasks.find(t=>t.id===id).owner
function step(p,l,id,type,extra={}){
 const actor=type==='accept'?'inspector':owner(p,id)
 return advanceCrew(p,l,{id,type,actor,...extra})
}
const submit=(p,l,id)=>step(p,step(p,l,id,'start'),id,'submit',{output:sha('output-'+id)})
const evidence=id=>({samples:12,passed:true,sha256:sha('observations-'+id)})
const accept=(p,l,id)=>step(p,l,id,'accept',{evidence:evidence(id)})
const finish=(p,l,id)=>accept(p,submit(p,l,id),id)
const complete=p=>p.tasks.reduce((l,t)=>finish(p,l,t.id),{})

test('a plan describes roles, not active agents. Seeds and keys ignore input ordering',()=>{
 const p=fixture(),saved=clone(p),first=planCrew(p)
 assert.deepEqual(first.ready,['shade','shell'])
 assert.deepEqual(first.blocked,['detail','join','qa'])
 assert.deepEqual(first.tasks.join.waitingFor,['detail','shade'])
 assert.equal(first.ownerCount,5);assert.equal(first.roleCount,3)
 assert.equal(first.observedRunning,null);assert.deepEqual(first.running,[])
 assert.equal(planCrew(p,{}, {activeAgents:[]}).observedRunning,0)
 assert.equal(planCrew(p,{}, {activeAgents:['actual-1']}).observedRunning,1)
 assert.throws(()=>planCrew(p,{}, {activeAgents:['worker','WORKER']}))
 assert.equal(first.tasks.shell.seed,seedFor(42,'plaza','hall','coarse'))
 assert.notEqual(seedFor(42,'a-b','c','d'),seedFor(42,'a','b-c','d'))
 assert.notEqual(seedFor(42,'a','b','c'),seedFor(42,'a','b','d'))
 assert.notEqual(seedFor(42,'a','b','c'),seedFor(42,'a','x','c'))
 assert.notEqual(seedFor(42,'a','b','c'),seedFor(42,'x','b','c'))
 for(const seed of [-1,1.25,NaN,'1',2**32])assert.throws(()=>seedFor(seed,'a','b','c'))
 assert.deepEqual(p,saved)
 assert.deepEqual(validateCrew(validateCrew(p)),validateCrew(p))
 p.tasks.reverse();p.tasks[1].dependsOn.reverse()
 assert.deepEqual(planCrew(p),first)
 assert.deepEqual(planCrew(p,clone(first.ledger)),first)
})

test('write ownership is exclusive across layers and preserved on Windows path aliases',()=>{
 const drive=['X:','sample'].join('\\'),network=['','','host','share'].join('\\')
 for(const path of ['parts','PARTS/SHELL.MJS','parts\\Shell.mjs','parts/shell.mjs/sub',
  'directed','frozen/a.mjs','FROZEN','..','X:relative',drive,'one/../two',
  '/root',network,'./part','two//three','x.','nul.txt','a:b','a?b','*.txt']){
  const p=fixture();p.tasks[1].writes=[path]
  assert.throws(()=>validateCrew(p),undefined,path)
 }
 const good=fixture()
 good.tasks[1].writes=['parts/shell.mjs-extra']
 assert.doesNotThrow(()=>validateCrew(good))
 const q=fixture()
 q.tasks[4].writes=['parts/shell.mjs']
 assert.throws(()=>validateCrew(q),/write path/)
})

test('a dependency must exist, be acyclic and strictly earlier. Review is independent',()=>{
 for(const [mutate,pattern] of [
  [t=>t[0].id='SHADE',/Duplicate/],
  [t=>t[4].dependsOn=['unknown'],/Unknown dependency/],
  [t=>t[0].dependsOn=['qa'],/cycle/],
  [t=>t[2].layer=0,/earlier/],
  [t=>t[4].owner='D',/independent/],
  [t=>t[4].owner='a',/independent/],
  [t=>t[4].ids=['new'],/cannot own/],
  [t=>t[0].ids=['BASE'],/Protected/],
  [t=>t[3].writes=[],/write scope/],
  [t=>t[3].dependsOn=[],/dependency/],
  [t=>t[1].ids=['hall'],/Object id conflict/],
  [t=>t[1].id='__proto__',/Invalid/],
  [t=>t[1].layer=-1,/layer/],
  [t=>t[1].role='publish',/role/],
  [t=>t[1].inputs={map:'same-file-name'},/content hash/]
 ]){
  const p=fixture();mutate(p.tasks)
  assert.throws(()=>validateCrew(p),pattern)
 }
})

test('a replacement consumes exactly one current head, with explicit retirement checks',()=>{
 for(const mutate of [
  t=>delete t.replaces,t=>delete t.dependsOn,t=>t.variant='proxy',
  t=>t.replaces[0].from='shade',t=>t.replaces[0].id='trees',
  t=>t.replaces.push(clone(t.replaces[0])),
  t=>t.replaces[0].checks.mesh=[],t=>delete t.replaces[0].checks.reflection,
  t=>t.replaces[0].checks.collision=[''],t=>t.replaces[0].checks.reflection={na:' '}
 ]){
  const p=fixture();mutate(p.tasks[2])
  assert.throws(()=>validateCrew(p))
 }
 const p=fixture()
 p.tasks.push({...clone(p.tasks[2]),id:'fork',variant:'alternate',writes:['parts/fork.mjs']})
 assert.throws(()=>validateCrew(p),/conflict/)
 const next=p.tasks.at(-1)
 next.layer++;next.dependsOn=['detail'];next.replaces[0].from='detail'
 assert.doesNotThrow(()=>validateCrew(p))
})

test('only a separate measured acceptance releases the next layer',()=>{
 const p=fixture(),initial=planCrew(p).ledger
 assert.throws(()=>step(p,initial,'join','start'),/ready/)
 assert.throws(()=>step(p,initial,'shell','start',{actor:'c'}),/owner/)
 assert.throws(()=>step(p,initial,'shell','submit',{output:sha('x')}))
 const l=submit(p,initial,'shell')
 assert.equal(initial.history.length,0)
 assert.deepEqual(planCrew(p,l).submitted,['shell'])
 assert.deepEqual(planCrew(p,l).ready,['shade'])
 for(const proof of [undefined,{}, {samples:1,passed:true},{...evidence('x'),extra:'untracked'},
  {...evidence('x'),samples:0},{...evidence('x'),samples:1.5},{...evidence('x'),passed:false},
  {...evidence('x'),sha256:l.tasks.shell.output}]){
  assert.throws(()=>step(p,l,'shell','accept',proof?{evidence:proof}:{}))
 }
 assert.throws(()=>step(p,l,'shell','accept',{actor:'A',evidence:evidence('x')}),/Independent/)
 const after=accept(p,l,'shell')
 assert.equal(after.tasks.shell.reviewer,'inspector')
 assert.deepEqual(after.history.map(h=>h.type),['start','submit','accept'])
 assert.deepEqual(planCrew(p,after).ready,['shade','detail'])
 assert.throws(()=>accept(p,after,'shell'))
})

test('resume is explicit, preserves the attempt history and rejects late results',()=>{
 const p=fixture();p.tasks[1].owner='a'
 const l=step(p,{},'shell','start')
 assert.deepEqual(planCrew(p,l).running,['shell'])
 assert.equal(planCrew(p,l).observedRunning,null)
 assert.equal(l.tasks.shade.busyWith,'shell')
 assert.throws(()=>step(p,l,'shade','start'))
 assert.deepEqual(planCrew(p,clone(l)).ledger,l)
 assert.throws(()=>step(p,l,'shell','resume'))
 const recovered=step(p,clone(l),'shell','resume',{reason:'worker stopped'})
 assert.equal(recovered.tasks.shell.status,'ready')
 const retry=step(p,recovered,'shell','start')
 assert.equal(retry.tasks.shell.attempt,2)
 assert.throws(()=>step(p,retry,'shell','submit',{attempt:1,output:sha('late')}),/Stale/)
 assert.throws(()=>step(p,retry,'shell','submit',{key:sha('late'),output:sha('x')}),/Stale/)
 assert.deepEqual(retry.history.map(h=>h.type),['start','resume','start'])
})

test('removing and restoring a task never reuses its original attempt',()=>{
 const p=fixture(),first=step(p,{},'shell','start')
 const {attempt,key}=first.tasks.shell
 const reduced=planCrew({...p,tasks:[p.tasks[1]]},first)
 assert.ok(reduced.invalidated.includes('shell'))
 const next=step(p,clone(reduced.ledger),'shell','start')
 assert.equal(next.tasks.shell.key,key)
 assert.equal(next.tasks.shell.attempt,attempt+1)
 assert.throws(()=>step(p,next,'shell','submit',{attempt,key,output:sha('late')}),/Stale/)
 assert.equal(step(p,next,'shell','submit',{attempt:2,key,output:sha('current')}).tasks.shell.status,
  'submitted')
})

test('a failed review sends the responsible branch back without disturbing accepted siblings',()=>{
 const p=fixture(),l=complete(p)
 assert.deepEqual(planCrew(p,clone(l)).accepted,['shade','shell','detail','join','qa'])
 assert.throws(()=>step(p,l,'detail','fail',{target:'shade',reason:'unrelated'}),/upstream/)
 assert.throws(()=>step(p,l,'qa','fail',{target:'shell'}),/reason/)
 const retry=step(p,l,'qa','fail',{target:'shell',reason:'proxy collision still present'})
 assert.deepEqual(planCrew(p,clone(retry)).ready,['shell'])
 assert.deepEqual(planCrew(p,retry).accepted,['shade'])
 assert.deepEqual(planCrew(p,retry).blocked,['detail','join','qa'])
 assert.equal(retry.tasks.detail.output,undefined)
 assert.deepEqual(retry.history.slice(-4).map(h=>h.type),['fail','invalidate','invalidate','invalidate'])
 assert.equal(retry.history.at(-4).reportedBy,'qa')
 const updated=finish(p,retry,'shell')
 assert.deepEqual(planCrew(p,updated).ready,['detail'])
 assert.equal(updated.tasks.shell.attempt,2)
})

test('input bytes, master or local seeds, dependency edits and stale files invalidate only their consumers',()=>{
 const base=fixture(),l=complete(base)
 for(const [edit,invalidated] of [
  [p=>p.tasks[0].inputs.survey=sha('new bytes'),['shell','detail','join','qa']],
  [p=>p.seed++,['shell','detail','join','qa']],
  [p=>p.tasks[1].seed++,['shade','join','qa']],
  [p=>p.tasks[1].writes=['parts/other.mjs'],['shade','join','qa']],
  [p=>p.tasks[3].dependsOn=['detail'],['join','qa']],
  [p=>p.tasks[2].replaces[0].checks.mesh.push('patches'),['detail','join','qa']]
 ]){
  const p=clone(base);edit(p)
  const next=planCrew(p,l)
  assert.deepEqual(next.invalidated,invalidated)
  assert.deepEqual(planCrew(p,clone(next.ledger)).invalidated,[])
 }
 const drift=planCrew(base,l,{staleOutputs:['detail']})
 assert.deepEqual(drift.invalidated,['detail','join','qa'])
 assert.deepEqual(drift.accepted,['shade','shell'])
 assert.deepEqual(drift.ready,['detail'])
 assert.equal(drift.tasks.detail.output,undefined)
 assert.deepEqual(planCrew(base,clone(drift.ledger)).invalidated,[])
 assert.throws(()=>planCrew(base,l,{staleOutputs:['missing']}))
 assert.deepEqual(planCrew(base,l).blocked,[])
})

test('a changed ancestor output reaches consumers even if intermediate bytes are identical',()=>{
 const p=fixture(),l=complete(p)
 const retry=planCrew(p,l,{staleOutputs:['shell']}).ledger
 const submitted=step(p,step(p,retry,'shell','start'),'shell','submit',{output:sha('updated proxy')})
 const rebuilt=finish(p,accept(p,submitted,'shell'),'detail')
 assert.equal(rebuilt.tasks.detail.output,l.tasks.detail.output)
 assert.notEqual(rebuilt.tasks.join.key,l.tasks.join.key)
 assert.equal(rebuilt.tasks.shade.key,l.tasks.shade.key)
})

test('the observed snapshot remains pinned between events including JSON recovery',()=>{
 const p=fixture(),l=complete(p),inputs={shell:{survey:sha('second visit')}}
 const r=planCrew(p,l,{inputs})
 assert.deepEqual(r.invalidated,['shell','detail','join','qa'])
 assert.deepEqual(planCrew(p,r.ledger).invalidated,[])
 const updated=finish(p,clone(r.ledger),'shell')
 assert.equal(updated.tasks.shell.key,r.tasks.shell.key)
 assert.deepEqual(planCrew(p,updated,{inputs}).ready,['detail'])
 assert.deepEqual(planCrew(p,updated,{inputs:{shell:p.tasks[0].inputs}}).invalidated,
  ['shell','detail','join','qa'])
 assert.throws(()=>planCrew(p,l,{inputs:{shell:{}}}),/Incomplete/)
 assert.throws(()=>planCrew(p,l,{inputs:{other:{}}}),/Unknown/)
})

test('bad restored state cannot promote unreviewed work or replace measured results',()=>{
 const p=fixture(),l=complete(p)
 for(const edit of [
  l=>l.history.pop(),l=>delete l.tasks.qa.evidence,l=>l.tasks.qa.output=sha('different'),
  l=>l.history[2].evidence.samples=0,l=>l.history[2].actor='a',l=>l.history[1].seq++,
  l=>l.tasks.shell.status='ready',l=>delete l.tasks.qa,l=>l.version++
 ]){
  const broken=clone(l);edit(broken)
  assert.throws(()=>planCrew(p,broken))
 }
 const unfinished=planCrew(p).ledger
 unfinished.tasks.shell.status='accepted'
 assert.throws(()=>planCrew(p,unfinished))
})

test('contributors cannot approve their own transitive assembly or keep a legacy self-review',()=>{
 const p=fixture(),done=complete(p)
 const joined=submit(p,['shell','detail','shade'].reduce((l,id)=>finish(p,l,id),{}),'join')
 for(const actor of ['a','B','c','D']){
  assert.throws(()=>step(p,joined,'join','accept',{actor,evidence:evidence('join')}),/Independent/)
 }
 assert.equal(step(p,joined,'join','accept',{actor:'e',evidence:evidence('join')}).tasks.join.status,'accepted')
 const old=clone(done)
 old.history.find(h=>h.type==='accept'&&h.id==='join').actor=old.tasks.join.reviewer='a'
 const recovered=planCrew(p,old)
 assert.deepEqual(recovered.invalidated,['join','qa'])
 assert.deepEqual(recovered.accepted,['shade','shell','detail'])
 assert.deepEqual(planCrew(p,clone(recovered.ledger)).ready,['join'])
})

test('returning work requires an assigned owner or the recorded reviewer and a valid recovery history',()=>{
 const p=fixture(),done=complete(p)
 const change={target:'shell',reason:'corner defect'}
 for(const actor of ['unassigned','a','b','d']){
  assert.throws(()=>step(p,done,'qa','fail',{...change,actor}),/owner or recorded reviewer/)
 }
 const returned=step(p,done,'qa','fail',{...change,actor:'inspector'})
 assert.deepEqual(planCrew(p,clone(returned)).accepted,['shade'])
 const bad=[
  h=>h.key=sha('stale'),h=>h.actor='unassigned',h=>h.reason=' ',h=>h.reportedBy='missing',
  h=>h.notes='unexpected',h=>delete h.reason
 ]
 for(const edit of bad){
  const copy=clone(returned)
  edit(copy.history.find(h=>h.type==='fail'))
  assert.throws(()=>planCrew(p,copy))
 }
 const running=step(p,{},'shell','start')
 assert.throws(()=>step(p,running,'shell','fail',{reason:'new',actor:'inspector'}))
 const resumed=step(p,running,'shell','resume',{reason:'interrupted'})
 for(const edit of [h=>h.actor='b',h=>h.key=sha('other'),h=>h.output=sha('wrong')]){
  const copy=clone(resumed)
  edit(copy.history.at(-1))
  assert.throws(()=>planCrew(p,copy))
 }
 const withExtra=clone(done)
 withExtra.tasks.shell.comment='not part of the ledger'
 assert.throws(()=>planCrew(p,withExtra),/ledger task fields/)
})
