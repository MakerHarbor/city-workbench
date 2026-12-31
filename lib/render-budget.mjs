// Local filesystem and process snapshots. No persistent service or global cap.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {performance} from 'node:perf_hooks'

const MiB=1024**2
function integer(n,key,min=0){
 if(!Number.isSafeInteger(n)||n<min)throw Error('Invalid '+key)
 return n
}
function directory(workDir){
 if(typeof workDir!=='string'||!workDir.trim())throw TypeError('Provide a workDir path')
 return path.resolve(workDir)
}
function existingParent(target){
 let current=target
 for(;;){
  try{
   if(!fs.statSync(current).isDirectory())throw Error('Expected a directory: '+current)
   return current
  }catch(e){
   if(e.code!=='ENOENT'||current===path.dirname(current))throw e
   current=path.dirname(current)
  }
 }
}

export function planRender({workDir,width,height,frames=1,bytesPerFrame,modelBytes=0,reserveBytes=1024*MiB}={}){
 const target=directory(workDir)
 integer(width,'width',1)
 integer(height,'height',1)
 integer(frames,'frames',1)
 integer(modelBytes,'modelBytes')
 integer(reserveBytes,'reserveBytes')
 const pixels=integer(width*height,'frame dimensions',1)
 bytesPerFrame=integer(bytesPerFrame??pixels*4,'bytesPerFrame',1)
 const frameBytes=integer(frames*bytesPerFrame,'frame storage')
 // Reserve a staging frame in addition to the output set and one model copy.
 const projectedScratchBytes=integer(frameBytes+bytesPerFrame+modelBytes,'scratch size')
 const requiredBytes=integer(projectedScratchBytes+reserveBytes,'required disk')
 const diskProbeDir=existingParent(target),stat=fs.statfsSync(diskProbeDir,{bigint:true})
 const available=stat.bavail*stat.bsize
 const freeDiskBytes=available>BigInt(Number.MAX_SAFE_INTEGER)?Number.MAX_SAFE_INTEGER:Math.max(0,Number(available))
 const hardware={platform:os.platform(),arch:os.arch(),release:os.release(),
   cpus:os.availableParallelism(),cpuModel:os.cpus()[0]?.model??'unknown',
   totalMemoryBytes:os.totalmem(),freeMemoryBytes:os.freemem()}
 // Planning estimate only. Decoded models, browser overhead and samples
 // depend on the renderer, and free memory excludes reclaimable caches.
 const estimatedWorkingBytes=integer(512*MiB+pixels*48+modelBytes*4,'working memory')
 const recommendedHeavyJobs=hardware.totalMemoryBytes<=12*1024*MiB?1:
   Math.max(1,Math.min(4,Math.floor(hardware.cpus/2),Math.floor(hardware.freeMemoryBytes/estimatedWorkingBytes)))
 return {workDir:target,diskProbeDir,width,height,frames,bytesPerFrame,modelBytes,frameBytes,
   freeDiskBytes,reserveBytes,projectedScratchBytes,requiredBytes,estimatedWorkingBytes,hardware,
   recommendedHeavyJobs,fits:freeDiskBytes>=requiredBytes}
}

// The lock is published by renaming a PRIVATE, already populated directory.
// An occupied lock is never empty. A second rename cannot replace it. Each
// token has a unique name so stale waiters cannot remove a successor's token.
const processBirth=Date.now()-process.uptime()*1000
// Some sandboxed macOS callers can inspect PID liveness but not system boot time.
let bootTime=0
try{bootTime=Date.now()-os.uptime()*1000}catch{}
const tokenPattern=/^owner-([1-9]\d{0,9})-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/
const occupied=e=>['EEXIST','ENOTEMPTY','EPERM','EACCES'].includes(e.code)
function removeClaim(dir,token){
 // Only rmdir. Never recursively remove anything, including unfamiliar files.
 try{fs.rmdirSync(path.join(dir,token))}
 catch(e){if(e.code==='ENOENT')return;throw e}
 try{fs.rmdirSync(dir)}
 catch(e){if(e.code!=='ENOENT'&&!occupied(e))throw e}
}
function stale(lock){
 let token
 try{
   const info=fs.lstatSync(lock)
   if(!info.isDirectory()||info.isSymbolicLink())throw Error('Unexpected render lock path')
   const names=fs.readdirSync(lock)
   if(names.length===0){
     // Recover a crash between token and lock cleanup. A new claim always
     // contains a marker, so rmdir cannot remove a successor.
     try{fs.rmdirSync(lock)}catch(e){if(!occupied(e)&&e.code!=='ENOENT')throw e}
     return null
   }
   const m=tokenPattern.exec(names[0])
   if(names.length!==1||!m)throw Error('Unrecognized render lock contents')
   token=names[0]
   const stat=fs.lstatSync(path.join(lock,token))
   if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Invalid render owner token')
   // A live PID must not be evicted just because a render is taking a long time.
   const pid=Number(m[1])
   if(pid>2147483647)throw Error('Invalid render owner PID')
   if(stat.birthtimeMs>0&&stat.birthtimeMs<bootTime-60000)return token
   if(pid===process.pid&&stat.birthtimeMs>0&&stat.birthtimeMs<processBirth-1000)return token
   try{process.kill(pid,0)}
   catch(e){
     if(e.code==='ESRCH')return token
     if(e.code!=='EPERM')throw e
   }
   return false
 }catch(e){if(e.code==='ENOENT')return null;throw e}
}

export async function withRenderSlot(workDir,asyncJob,{timeoutMs=600000,pollMs=250,signal}={}){
 if(typeof asyncJob!=='function')throw TypeError('Expected a render callback')
 integer(timeoutMs,'timeoutMs')
 integer(pollMs,'pollMs',1)
 signal?.throwIfAborted()
 const target=directory(workDir)
 fs.mkdirSync(target,{recursive:true})
 const root=fs.realpathSync(target),lock=path.join(root,'.city-render.lock')
 const token='owner-'+process.pid+'-'+randomUUID(),claim=path.join(root,'.city-render-'+token)
 const start=performance.now()
 let held=false
 fs.mkdirSync(claim,{mode:0o700})
 try{
   fs.mkdirSync(path.join(claim,token),{mode:0o700})
 }catch(e){fs.rmdirSync(claim);throw e}
 try{
   for(;;){
     signal?.throwIfAborted()
     const old=stale(lock)
     if(old)removeClaim(lock,old)
     if(old!==false){
       try{
         fs.renameSync(claim,lock)
         held=true
         break
       }catch(e){if(!occupied(e)||(['EACCES','EPERM'].includes(e.code)&&!fs.existsSync(lock)))throw e}
     }
     const remaining=timeoutMs-(performance.now()-start)
     if(remaining<=0)throw Object.assign(Error('Timed out waiting for render slot in '+target),{code:'ETIMEDOUT'})
     await sleep(Math.min(pollMs,remaining,2147483647),undefined,{signal})
   }
   return await asyncJob()
 }finally{
   removeClaim(held?lock:claim,token)
 }
}
