import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {setTimeout as pause} from 'node:timers/promises'
import {planRender,withRenderSlot} from '../lib/render-budget.mjs'
const slot=new URL('../lib/render-budget.mjs',import.meta.url).href
function folder(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cw-render-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 return dir
}
function child(workDir,body){
 const script="import {withRenderSlot} from "+JSON.stringify(slot)+";const dir="+JSON.stringify(workDir)+";"+body
 return spawnSync(process.execPath,['--input-type=module','-e',script],{timeout:10000,encoding:'utf8'})
}
const wait={timeoutMs:2000,pollMs:4}
test('preflight inspects the real filesystem and host without creating output',t=>{
 const parent=folder(t),workDir=path.join(parent,'stills')
 const a=planRender({workDir,width:1920,height:1080,frames:12,bytesPerFrame:500000,modelBytes:3000000})
 assert.equal(a.diskProbeDir,parent)
 assert.equal(fs.existsSync(workDir),false)
 assert.equal(a.frameBytes,6000000)
 assert.equal(a.projectedScratchBytes,9500000)
 assert.equal(a.requiredBytes,9500000+1024**3)
 assert.equal(a.fits,a.freeDiskBytes>=a.requiredBytes)
 assert.equal(a.hardware.totalMemoryBytes,os.totalmem())
 assert.ok(a.hardware.freeMemoryBytes>=0&&a.hardware.cpus>=1)
 assert.equal(a.hardware.arch,os.arch())
 if(os.totalmem()<=12*1024**3)assert.equal(a.recommendedHeavyJobs,1)
 assert.deepEqual(JSON.parse(JSON.stringify(a)),a)
 const b=planRender({workDir,width:4,height:3,reserveBytes:Number.MAX_SAFE_INTEGER-512})
 assert.equal(b.bytesPerFrame,48)
 assert.equal(b.fits,false)
})
test('invalid sizes, existing files and overflow are rejected',t=>{
 const workDir=folder(t),base={workDir,width:10,height:10}
 for(const opts of [{width:0},{height:2.8},{frames:NaN},{bytesPerFrame:-1},{modelBytes:-10},
   {workDir:''},{width:Number.MAX_SAFE_INTEGER},{reserveBytes:Infinity}]){
   assert.throws(()=>planRender({...base,...opts}))
 }
 const blocked=path.join(workDir,'file')
 fs.writeFileSync(blocked,'test')
 assert.throws(()=>planRender({...base,workDir:blocked}),/directory/)
})
test('same directory serializes asynchronous jobs, including after an error',async t=>{
 const dir=folder(t)
 let running=0,peak=0
 const values=await Promise.allSettled([1,2,3,4,5].map(n=>withRenderSlot(dir,async()=>{
   peak=Math.max(peak,++running)
   await pause(6)
   running--
   if(n===1)throw Error('fixture')
   return n
 },wait)))
 assert.equal(peak,1)
 assert.equal(values[0].reason.message,'fixture')
 assert.deepEqual(values.slice(1).map(a=>a.value),[2,3,4,5])
 assert.deepEqual(fs.readdirSync(dir),[])
})
test('independent roots never share a slot and timeout leaves the holder intact',async t=>{
 const dir=folder(t),other=folder(t)
 await withRenderSlot(dir,async()=>{
   assert.equal(await withRenderSlot(other,async()=>123,wait),123)
   await assert.rejects(withRenderSlot(dir,()=>assert.fail(),{timeoutMs:20,pollMs:3}),{code:'ETIMEDOUT'})
   const abort=new AbortController()
   const waiting=withRenderSlot(dir,()=>assert.fail(),{signal:abort.signal})
   abort.abort()
   await assert.rejects(waiting,{name:'AbortError'})
   assert.deepEqual(fs.readdirSync(dir),['.city-render.lock'])
 },wait)
 assert.deepEqual(fs.readdirSync(dir),[])
})
test('a second process cannot enter a live slot',async t=>{
 const dir=folder(t)
 await withRenderSlot(dir,async()=>{
   const r=child(dir,"try{await withRenderSlot(dir,async()=>process.exit(99),{timeoutMs:40,pollMs:5})}catch(e){if(e.code!=='ETIMEDOUT')throw e}")
   assert.equal(r.status,0,r.stderr)
 },wait)
 assert.deepEqual(fs.readdirSync(dir),[])
})
test('crash recovery reclaims only the dead PID marker, including simultaneous waiters',async t=>{
 const dir=folder(t)
 const r=child(dir,"await withRenderSlot(dir,async()=>process.exit(77))")
 assert.equal(r.status,77,r.stderr)
 assert.deepEqual(fs.readdirSync(dir),['.city-render.lock'])
 let count=0
 await Promise.all([0,1,2].map(()=>withRenderSlot(dir,async()=>{
   assert.equal(count++,0)
   await pause(7)
   count--
 },wait)))
 assert.deepEqual(fs.readdirSync(dir),[])
 fs.mkdirSync(path.join(dir,'.city-render.lock'))
 assert.equal(await withRenderSlot(dir,()=>42,wait),42)
})
test('foreign lock contents remain untouched',async t=>{
 const dir=folder(t),lock=path.join(dir,'.city-render.lock')
 fs.mkdirSync(lock)
 fs.writeFileSync(path.join(lock,'notes'),'preserve')
 await assert.rejects(withRenderSlot(dir,()=>assert.fail(),wait),/Unrecognized/)
 assert.equal(fs.readFileSync(path.join(lock,'notes'),'utf8'),'preserve')
 assert.deepEqual(fs.readdirSync(dir),['.city-render.lock'])
})
