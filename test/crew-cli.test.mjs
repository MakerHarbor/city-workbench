import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,
  rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const cli=fileURLToPath(new URL('../lib/crew-cli.mjs',import.meta.url))
const hash=data=>createHash('sha256').update(data).digest('hex')
const encode=x=>typeof x==='string'||Buffer.isBuffer(x)?x:JSON.stringify(x)
function invoke(dir,args,data,status=0){
  const result=spawnSync(process.execPath,[cli,...args],{
    cwd:dir,input:data===undefined?undefined:encode(data),encoding:'utf8',timeout:15000,
    shell:false,windowsHide:true
  })
  assert.ifError(result.error)
  assert.equal(result.stderr,'')
  assert.equal(result.status,status,result.stdout)
  const out=JSON.parse(result.stdout)
  assert.equal(out.ok,status===0)
  assert.ok(!result.stdout.includes(basename(dir)),'local folder in command output')
  return out
}

function setup(t){
  const base=realpathSync(tmpdir()),dir=mkdtempSync(join(base,'cw-crew-'))
  t.after(()=>{
    assert.equal(dirname(realpathSync(dir)),base)
    assert.match(basename(dir),/^cw-crew-[A-Za-z0-9]+$/)
    rmSync(dir,{recursive:true})
  })
  const write=(name,data)=>writeFileSync(join(dir,name),encode(data))
  const bytes=(name='state.json')=>readFileSync(join(dir,name),'utf8')
  const plan={
    seed:42,version:1,protected:{paths:['original/camera.mjs'],ids:['old']},
    tasks:[
      {id:'shell',owner:'a',layer:0,writes:['shell.mjs','mesh.bin'],ids:['shell'],
        inputFiles:{control:'观测 samples.csv'}},
      {id:'light',owner:'b',role:'build',writes:['light.mjs']},
      {id:'join',owner:'c',role:'assemble',layer:1,writes:['scene.mjs'],dependsOn:['shell','light']},
      {id:'check',owner:'d',role:'review',layer:2,dependsOn:['join']}
    ]
  }
  write('plan.json',plan)
  write('观测 samples.csv','0.82')
  write('mesh.bin',Buffer.alloc(300000,9))
  write('shell.mjs','throw Error("must never import")')
  write('light.mjs','lighting')
  write('scene.mjs','assembly')
  write('review.json',{passed:true,samples:3})
  write('report.txt','independent observations')
  const call=(cmd,opt=[],data,code=0)=>invoke(dir,[cmd,'plan.json',...opt],data,code)
  const state=['--ledger','state.json']
  return {dir,plan,bytes,write,call,state,inspect:()=>call('inspect',state),sync:()=>call('sync',state),
    event:(x,code=0)=>call('event',[...state,'--event','-'],x,code)}
}
const start=(id,actor)=>({id,actor,type:'start'})
const submit=(id,actor)=>({id,actor,type:'submit'})
const accept=(id,actor='reviewer')=>({id,actor,type:'accept',evidence:{passed:true,samples:3,file:'review.json'}})
const work=(id,actor)=>[start(id,actor),submit(id,actor),accept(id)]
const throughJoin=[...work('shell','a'),...work('light','b'),...work('join','c')]
const done=[...throughJoin,start('check','d'),{...submit('check','d'),outputFile:'report.txt'},accept('check')]

test('The offline CLI tracks real files and does not infer concurrent agents from assignments',t=>{
  const {dir,call,state,write,bytes,inspect}=setup(t)
  const pure=call('validate')
  assert.equal(pure.saved,false)
  assert.deepEqual(pure.ready,['light','shell'])
  assert.deepEqual(pure.blocked,['join','check'])
  assert.equal(pure.tasks.shell.inputs.control,hash('0.82'))
  assert.equal(pure.ownerCount,4)
  assert.equal(pure.observedRunning,null)
  assert.equal(existsSync(join(dir,'state.json')),false)
  write('handoff.json',done)
  const report=call('event',[...state,'--event','handoff.json'])
  assert.deepEqual(report.accepted,['light','shell','join','check'])
  assert.equal(report.applied,12)
  assert.equal(report.historyLength,12)
  assert.equal(report.tasks.shell.output,hash(JSON.stringify([
    ['mesh.bin',hash(Buffer.alloc(300000,9))],['shell.mjs',hash(bytes('shell.mjs'))]
  ])))
  assert.equal(report.tasks.light.output,hash('lighting'))
  assert.equal(report.tasks.check.output,hash('independent observations'))
  assert.equal(report.tasks.shell.evidence.sha256,hash(bytes('review.json')))
  const saved=bytes()
  assert.ok(!saved.includes(basename(dir))&&!saved.includes('观测')&&!saved.includes('review.json'))
  assert.deepEqual(inspect().accepted,report.accepted)
  assert.equal(bytes(),saved)
  assert.deepEqual(readdirSync(dir).filter(k=>/\.(?:part|lock)$/.test(k)),[])
})

test('Read-only invalidation, sync and a subsequent repair preserve the other branch',t=>{
  const {event,inspect,sync,bytes,write,dir}=setup(t)
  const initial=event(done),before=bytes(),key=initial.tasks.shell.key
  write('观测 samples.csv','0.84')
  const read=inspect()
  assert.deepEqual(read.invalidated,['shell','join','check'])
  assert.deepEqual(read.accepted,['light'])
  assert.deepEqual(read.ready,['shell'])
  assert.notEqual(read.tasks.shell.key,key)
  assert.equal(read.tasks.light.key,initial.tasks.light.key)
  assert.equal(bytes(),before)
  assert.equal(event({...start('shell','a'),expectedKey:key},2).error,'stale-key')
  assert.equal(bytes(),before)
  assert.deepEqual(sync().invalidated,read.invalidated)
  assert.deepEqual(inspect().invalidated,[])
  event([...work('shell','a'),...work('join','c')])
  write('mesh.bin',Buffer.alloc(300000,8))
  const drift=inspect()
  assert.deepEqual(drift.staleOutputs,['shell'])
  assert.deepEqual(drift.invalidated,['shell','join','check'])
  assert.deepEqual(drift.accepted,['light'])
  unlinkSync(join(dir,'mesh.bin'))
  assert.deepEqual(sync().staleOutputs,['shell'])
  const unchanged=bytes()
  event(work('shell','a'),2)
  assert.equal(bytes(),unchanged,'no partially applied start on a missing output')
  unlinkSync(join(dir,'观测 samples.csv'))
  assert.equal(event(start('shell','a'),2).error,'missing-or-linked-file')
  assert.equal(bytes(),unchanged)
})

test('Event batches are atomic. Resume and failure require actual new submissions and checks',t=>{
  const {event,inspect,bytes}=setup(t)
  const running=event([start('shell','a'),start('light','b')])
  assert.equal(running.observedRunning,null)
  assert.deepEqual(running.running,['light','shell'])
  const before=bytes()
  event([submit('shell','a'),accept('shell','a')],2)
  event({...submit('shell','a'),output:hash('wrong')},2)
  event({...submit('shell','a'),outputFile:'report.txt'},2)
  event({...submit('shell','a'),command:'execute something'},2)
  event({...submit('shell','a'),snapshot:{activeAgents:['x']}},2)
  assert.equal(bytes(),before)
  const resumed=event({type:'resume',id:'shell',actor:'a',reason:'worker disconnected'})
  assert.deepEqual(resumed.ready,['shell'])
  const retry=event(start('shell','a'))
  assert.equal(retry.tasks.shell.attempt,2)
  event({...submit('shell','a'),attempt:1},2)
  assert.equal(event({...submit('shell','a'),expectedKey:running.tasks.shell.key,expectedAttempt:1},2)
    .error,'stale-attempt')
  const sent=event({...submit('shell','a'),key:retry.tasks.shell.key,attempt:2})
  event({...accept('shell'),expectedOutput:hash('stale')},2)
  event({...accept('shell'),evidence:{samples:1,passed:true,sha256:sent.tasks.shell.output}},2)
  event({...accept('shell'),evidence:{samples:1,passed:false,file:'review.json'}},2)
  event({...accept('shell'),evidence:{samples:1,passed:true,file:'review.json',notes:'omit'}},2)
  assert.deepEqual(inspect().submitted,['shell'])
  event([{...accept('shell'),expectedOutput:sent.tasks.shell.output},submit('light','b'),
    accept('light'),...work('join','c'),start('check','d')])
  const returned=event({type:'fail',id:'check',actor:'d',target:'shell',reason:'rim blocks camera'})
  assert.deepEqual(returned.ready,['shell'])
  assert.deepEqual(returned.blocked,['join','check'])
  assert.deepEqual(returned.accepted,['light'])
  assert.deepEqual(returned.invalidated,['join','check'])
  event(accept('shell'),2)
  assert.deepEqual(event([...work('shell','a'),...done.slice(6)]).accepted,['light','shell','join','check'])
})

test('Confinement and exclusive state updates reject ambiguous or unrelated files',t=>{
  const {dir,write,plan,bytes,call,state,sync,event}=setup(t)
  sync()
  const initial=bytes()
  write('state.json.lock','different writer')
  assert.equal(event(start('shell','a'),2).error,'ledger-busy')
  assert.equal(bytes('state.json.lock'),'different writer')
  unlinkSync(join(dir,'state.json.lock'))
  assert.equal(call('sync',['--ledger','plan.json'],undefined,2).error,'ledger-conflict')
  assert.equal(call('sync',['--ledger','report.txt'],undefined,2).error,'ledger-invalid-json')
  assert.equal(bytes('report.txt'),'independent observations')
  const networkName=['','','host','share'].join('\\')
  for(const name of ['../secret','X:'+'/relative','/absolute','a/../b','bad:stream',networkName,'NUL','state.json']){
    const copy=structuredClone(plan)
    copy.tasks[0].inputFiles.control=name
    write('plan.json',copy)
    call('sync',state,undefined,2)
  }
  write('plan.json',{...plan,tasks:plan.tasks.map((r,i)=>i? r : {...r,writes:['ORIGINAL/camera.mjs']})})
  call('sync',state,undefined,2)
  write('plan.json',plan)
  event('{"type":"fail","\\u0074ype":"start","id":"shell","actor":"a"}',2)
  assert.equal(bytes(),initial)
  write('state.json','{"partial":')
  assert.equal(event(start('shell','a'),2).error,'ledger-invalid-json')
  assert.equal(bytes(),'{"partial":')
  assert.deepEqual(readdirSync(dir).filter(k=>/\.(?:part|lock)$/.test(k)),[])
})

test('Root override resolves data files only inside the selected local directory',t=>{
  const {dir,write,plan}=setup(t)
  mkdirSync(join(dir,'job'))
  write('job/plan.json',plan)
  invoke(dir,['validate','job/plan.json'],undefined,2)
  assert.equal(invoke(dir,['validate','job/plan.json','--root','.']).tasks.shell.inputs.control,hash('0.82'))
  const link=join(dir,'job','linked')
  symlinkSync(dir,link,process.platform==='win32'?'junction':'dir')
  try{
    plan.tasks[0].inputFiles.control='linked/观测 samples.csv'
    write('job/plan.json',plan)
    assert.equal(invoke(dir,['validate','job/plan.json'],undefined,2).error,'missing-or-linked-file')
  }finally{unlinkSync(link)}
})

test('The reference plan and handoff run unchanged against local fixture files',t=>{
  const text=readFileSync(new URL('../references/crew.md',import.meta.url),'utf8')
  const [plan,handoff]=[...text.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map(m=>JSON.parse(m[1]))
  const {dir,write,call,inspect,event}=setup(t)
  for(const folder of ['observations','parts','results'])mkdirSync(join(dir,folder))
  write('plan.json',plan)
  write('observations/arcade.csv','u,v\n200,112')
  assert.deepEqual(call('validate').ready,['arcade'])
  assert.equal(inspect().saved,false)
  write('parts/arcade.mjs','export const width=4')
  write('results/arcade-check.json',{passed:true,samples:12})
  const result=event(handoff)
  assert.deepEqual(result.accepted,['arcade'])
  assert.deepEqual(result.ready,['join'])
  assert.equal(result.tasks.arcade.evidence.samples,12)
  assert.deepEqual(inspect().ready,['join'])
})

test('Preflight protects the plan and source inputs before assigning missing or linked outputs',t=>{
  const {dir,plan,call,write,event,bytes,state}=setup(t)
  const output=name=>{
    const draft=structuredClone(plan)
    draft.tasks[0].writes=[name]
    write('plan.json',draft)
    return call('inspect',state,undefined,2).error
  }
  assert.equal(output('plan.json'),'plan-conflict')
  assert.equal(output('state.json/leaf'),'ledger-conflict')
  assert.equal(output('观测 samples.csv'),'output-input-conflict')
  linkSync(join(dir,'观测 samples.csv'),join(dir,'alias.csv'))
  assert.equal(output('alias.csv'),'linked-output')
  const link=join(dir,'alias')
  symlinkSync(dir,link,process.platform==='win32'?'junction':'dir')
  try{
    assert.equal(output('alias/not-built.mjs'),'missing-or-linked-file')
    assert.equal(event(start('shell','a'),2).error,'missing-or-linked-file')
    assert.equal(existsSync(join(dir,'state.json')),false)
  }finally{unlinkSync(link)}
  const draft=structuredClone(plan)
  draft.tasks[1].inputFiles={mistake:'mesh.bin'}
  write('plan.json',draft)
  assert.equal(call('validate',[],undefined,2).error,'output-input-conflict')
  delete draft.tasks[1].inputFiles
  draft.tasks[3].inputFiles={inherited:'mesh.bin'}
  write('plan.json',draft)
  assert.deepEqual(call('validate').ready,['light','shell'])
  assert.equal(bytes('观测 samples.csv'),'0.82')
})

test('A member of a composite output cannot be its own proof, including after restart',t=>{
  const {write,event,bytes,inspect,sync}=setup(t)
  event([start('shell','a'),submit('shell','a')])
  const before=bytes()
  for(const proof of [{file:'mesh.bin'},{sha256:hash(bytes('shell.mjs'))}]){
    const ev=accept('shell')
    ev.evidence={passed:true,samples:1,...proof}
    assert.equal(event(ev,2).error,'evidence-is-output')
    assert.equal(bytes(),before)
  }
  event([accept('shell'),...done.slice(3)])
  const old=JSON.parse(bytes())
  old.tasks.shell.evidence.sha256=old.history[2].evidence.sha256=hash(bytes('shell.mjs'))
  write('state.json',old)
  const legacy=bytes()
  assert.deepEqual(inspect().staleOutputs,['shell'])
  assert.equal(bytes(),legacy)
  assert.deepEqual(sync().invalidated,['shell','join','check'])
  assert.deepEqual(inspect().accepted,['light'])
})

test('Rejected returns and damaged recovery events leave earlier accepted bytes intact',t=>{
  const {write,event,bytes,call,state}=setup(t)
  event(done)
  const previous=bytes()
  const failure={type:'fail',id:'check',target:'shell',reason:'corner review'}
  event({...failure,actor:'unassigned'},2)
  assert.equal(bytes(),previous)
  event({...failure,actor:'d'})
  const corrupted=JSON.parse(bytes())
  corrupted.history.find(h=>h.type==='fail').key=hash('wrong key')
  write('state.json',corrupted)
  const snapshot=bytes()
  assert.equal(call('sync',state,undefined,2).error,'Stale history entry')
  assert.equal(bytes(),snapshot)
})
