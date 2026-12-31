import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {panelTarget} from '../lib/panel-check.mjs'

const cli=fileURLToPath(new URL('../tools/check-render.mjs',import.meta.url))
function invoke(status,args,data,cwd){
  const input=typeof data==='string'||Buffer.isBuffer(data)?data:JSON.stringify(data)
  const child=spawnSync(process.execPath,[cli,...args],{
    cwd,encoding:'utf8',input,shell:false,windowsHide:true,timeout:25000
  })
  assert.ifError(child.error)
  assert.equal(child.stderr,'')
  assert.equal(child.status,status)
  const body=JSON.parse(child.stdout)
  assert.equal(child.stdout,JSON.stringify(body)+'\n')
  assert.equal(body.ok,status===0)
  if(status===2){
    assert.deepEqual(Object.keys(body),['ok','error'])
    assert.match(body.error,/^(invalid-arguments|invalid-json|invalid-input|input-unreadable|input-too-large)$/)
  }
  return body
}

test('probe uses the working disk and leaves unmeasured GPU details unset',()=>{
  const args=['probe','--width','640','--height','360','--frames','33']
  const status=spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:25000,windowsHide:true})
  assert.ifError(status.error)
  assert.equal(status.stderr,'')
  const {tools,budget,gpu,ok,uncovered}=JSON.parse(status.stdout)
  assert.equal(ok,budget.fits)
  assert.equal(status.status,ok?0:1)
  assert.equal(tools.node,process.versions.node)
  assert.equal(budget.requiredBytes,1024**3+640*360*4*34)
  assert.equal(Object.hasOwn(budget,'workDir'),false)
  assert.equal(gpu,null)
  assert.deepEqual(uncovered,['GPU not measured'])
  for(const bad of [['--width','5'],['--python','private'],['--frames','0'],['--frames','1e2']]){
    invoke(2,[...args.slice(0,5),...bad])
  }
})

test('stdin scout keeps a measured failure and permits an intentional cut',()=>{
  const samples=[0,1].map(frame=>({frame,position:[2*frame,0,0],quaternion:[0,0,0,1],focal:24}))
  const failed=invoke(1,['scout','-'],{samples})
  assert.equal(failed.firstFailure.rule,'positionStep')
  assert.equal(failed.firstFailure.frame,1)
  assert.deepEqual(failed.gpuFrames,[0,1])
  const fixed=invoke(0,['scout','-'],{samples,options:{cuts:[1]}})
  assert.equal(fixed.summary.cuts,1)
  assert.equal(fixed.summary.spatialChecks,0)
  invoke(2,['scout','-'],{samples,options:{spatial:'process.exit(77)'}})
  invoke(2,['scout','-'],{samples:[{...samples[0],position:'private'}]})
})

test('panel separates supported geometry, a displaced surface and missing visibility',()=>{
  const grid={origin:[-2,-1,-4],along:[1,0,0],up:[0,1,0],column:1,row:0,pitch:1,rise:2}
  const frame={frame:1,points:panelTarget(grid).points,viewport:[800,600],
    matrix:[.75,0,0,0,0,1,0,0,0,0,-1,-1,0,0,-.2,0]}
  const data={object:'wall',grid,frames:[frame],locked:[1,1]}
  const good=invoke(0,['panel','-'],data)
  assert.ok(good.pass&&good.checked===1&&good.visibilityFrames===0)
  const missing=invoke(1,['panel','-'],{...data,requireVisibility:true})
  assert.equal(missing.firstIssue.rule,'visibilitySample')
  frame.points=frame.points.map(([x,y,z])=>[x+.25,y,z])
  const bad=invoke(1,['panel','-'],data)
  assert.equal(bad.firstIssue.rule,'inPlaneM')
  assert.equal(bad.max.projectionPx,18.75)
  invoke(2,['panel','-'],{...data,requireVisibility:'false'})
})

test('a relative JSON file resolves in the caller directory, never as a module',()=>{
  const dir=mkdtempSync(join(tmpdir(),'cw-check-'))
  const name='review input.json',file=join(dir,name)
  try{
    writeFileSync(file,JSON.stringify({frames:9,selected:[7,1,4,5,4],cuts:[4,6]}))
    const plan=invoke(0,['plan',name],undefined,dir)
    assert.deepEqual(plan.direct,[1,7,4,5])
    assert.deepEqual(plan.adjacent,[[4,5]])
    writeFileSync(file,'process.exit(77)')
    assert.equal(invoke(2,['plan',name],undefined,dir).error,'invalid-json')
    writeFileSync(file,Buffer.alloc(8*1024**2+1))
    assert.equal(invoke(2,['plan',name],undefined,dir).error,'input-too-large')
    assert.equal(invoke(2,['plan','private-missing.json'],undefined,dir).error,'input-unreadable')
  }finally{unlinkSync(file);rmdirSync(dir)}
})

test('review reports pass through declared context and never execute retest text',()=>{
  const data={subject:'wall',expected:'Stable: "door"',protectedScope:['door'],
    metrics:{frames:3},uncovered:['lighting'],retest:'process.exit(77)'}
  assert.equal(invoke(0,['report','-'],data).retest,data.retest)
  const firstFailure={frame:1,object:'door',rule:'projection',range:[0,2],before:0,after:2}
  const bad=invoke(1,['report','-'],{...data,firstFailure})
  assert.deepEqual(bad.firstFailure,firstFailure)
  invoke(2,['report','-'],{...data,firstFailure:{...firstFailure,after:0}})
})

test('reject unknown commands, ambiguous JSON and private error details',()=>{
  for(const cmd of ['scout','plan','panel','report','__proto__']){
    invoke(2,[cmd,'-'],{private:'do not copy'})
  }
  const args=['plan','-']
  for(const input of [
    '{"frames":2,"selected":[0],"private":0}', '{"frames":2,"selected":[0],"fr\\u0061mes":1}',
    '{"frames":1e999,"selected":[0]}', '{"frames":2,"selected":[0]} private',
    Buffer.from([0xc0,0x80]),'['.repeat(33)+']'.repeat(33)
  ])invoke(2,args,input)
  assert.equal(invoke(2,args,Buffer.alloc(8*1024**2+1,32)).error,'input-too-large')
  invoke(2,['plan','-','--private'])
  invoke(2,['plan'])
})
