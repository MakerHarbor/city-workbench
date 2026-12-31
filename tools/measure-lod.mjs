// Offline browser measurements. Keep the GLBs and report beside the viewer.
import gameBrowser from '../lib/game-browser.cjs'
import {readFileSync as read,writeFileSync as write,mkdirSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

const [folder,out,w='1280',h='720']=process.argv.slice(2)
assert(folder&&out&&[w,h].every(n=>Number.isInteger(+n)&&+n>=320&&+n<=4096),'Usage: node tools/measure-lod.mjs input-dir output-dir [width] [height]')
const hash=data=>createHash('sha256').update(data).digest('hex')
const html=resolve(folder,'lod.html')
const input=hash(read(html))
const files=[0,1,2].map(i=>read(resolve(folder,'lod'+i+'.glb')))
const {chromium}=await import(pathToFileURL(resolve(process.env.DEPS||'node_modules','playwright-core/index.mjs')))
const args=['--disable-background-networking','--disable-sync','--disable-extensions','--ignore-gpu-blocklist','--enable-gpu']
if(process.platform==='darwin')args.push('--use-angle=metal')
const browser=await gameBrowser.launch(chromium,{channel:'chrome',headless:true,args})
const errors=[],net=[],shots=[]
try{
 const p=await browser.newPage({offline:true,viewport:{width:+w,height:+h}})
 p.on('pageerror',e=>{errors.push(String(e));console.log(e.message.slice(0,360))})
 p.on('console',m=>{if(m.type()==='error'){errors.push(m.text());console.log(m.text().slice(0,300))}})
 p.on('request',r=>{if(/^https?:/.test(r.url()))net.push(r.url())})
 await p.goto(pathToFileURL(html).href+'?print')
 await p.waitForFunction(()=>window.lodView||window.lodError,null,{timeout:60000})
 const error=await p.evaluate(()=>window.lodError)
 if(error)throw Error(error)
 mkdirSync(out,{recursive:true})
 const pose=async(mode,zoom=1)=>p.evaluate(([m,z])=>lodView.set(m,28,undefined,z),[mode,zoom])
 async function capture(file){
  const frame=await p.evaluate(()=>lodView.inspect())
  assert(!frame.lost&&!frame.webgl&&frame.levels.every(r=>r.drawnTriangles>0&&r.calls>0))
  const image=await p.screenshot({path:resolve(out,file),quality:96,timeout:45000})
  shots.push({file,sha256:hash(image),...frame})
 }
 const c=await pose('compare')
 assert.deepEqual(c.levels.map(v=>v.sha256),files.map(hash))
 assert.deepEqual(c.levels.map(v=>v.bytes),files.map(v=>v.length))
 await capture('comparison.jpg')
 await p.evaluate(()=>document.body.classList.add('clean'))
 await capture('compare-clean.jpg')
 for(let i=0;i<3;i++){
  await pose(i)
  await capture('lod'+i+'.jpg')
 }
 assert.equal(new Set(shots.slice(-3).map(s=>s.sha256)).size,3)
 for(const [i,z] of [1,.5,.22].entries()){
  const view=await pose('auto',z)
  assert.equal(view.levels[0].level,i)
 }
 await pose('compare')
 const report=await p.evaluate(()=>lodView.measure())
 assert.deepEqual(report.levels.map(v=>v.sha256),files.map(hash))
 assert.deepEqual(errors,[]);assert.deepEqual(net,[])
 const width=report.width,height=report.height
 assert(width===+w&&height===+h)
 write(resolve(out,'telemetry.json'),JSON.stringify({input,browser:browser.version(),platform:process.platform,arch:process.arch,
  capture:'Headless Chrome, offline, WebGL2, device pixel ratio 1',...report,shots,errors,net},null,2)+'\n')
 for(const {level,triangles,calls,frameMs,submitMs} of report.levels)
  console.log('LOD',level,'tris',triangles,'draws',calls,'rAF p50/p95',frameMs.median.toFixed(2),frameMs.p95.toFixed(2),'submit p50/p95',submitMs.median.toFixed(2),submitMs.p95.toFixed(2))
}finally{await browser.close()}
