// Optional local Chrome QA. The viewer itself needs no automation dependency.
import gameBrowser from '../lib/game-browser.cjs'
import {readFileSync as read,writeFileSync as write,mkdirSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {packEnvironment} from '../lib/radiance.mjs'
const probes=process.env.PROBES==='1'
const [folder,dir,range='all',w='1600',h='900']=process.argv.slice(2)
const {chromium}=await import(pathToFileURL(resolve(process.env.DEPS||'node_modules','playwright-core/index.mjs')))
const args=['--disable-background-networking','--disable-sync','--disable-extensions','--ignore-gpu-blocklist','--enable-gpu']
if(process.platform==='darwin')args.push('--use-angle=metal')
const browser=await gameBrowser.launch(chromium,{channel:'chrome',headless:true,args})
const src=resolve(folder,'dusk.html'),errors=[],net=[],frames=[]
try{
 const tab=await browser.newPage({offline:true,viewport:{width:+w,height:+h}})
 tab.on('pageerror',e=>{errors.push(String(e));console.log('page error',String(e).slice(0,220))})
 tab.on('console',m=>{if(m.type()==='error'){errors.push(m.text());console.log(m.text().slice(0,390))}})
 tab.on('request',r=>{if(/^https?:/.test(r.url()))net.push(r.url())})
 await tab.goto(pathToFileURL(src).href+'?clean&print'+(process.env.PLATE==='1'?'&plate':'')+(probes?'&probes':''))
 await tab.waitForFunction(()=>!!window.duskView||window.duskError,null,{timeout:50000})
 const issue=await tab.evaluate(()=>window.duskError)
 if(issue)throw Error(issue)
 // Intermediate background only. finish-trace restores the scene credit above all layers.
 if(process.env.PLATE==='1')await tab.evaluate(()=>document.querySelector('footer').hidden=true)
 const preset=await tab.evaluate(()=>window.duskView.cameras),n=preset.length
 mkdirSync(dir,{recursive:true})
 const shots=range==='all'?Array.from({length:n},(_,i)=>i):range.split(',').map(Number)
 let stats
 for(const i of shots){
  const a=await tab.evaluate(i=>window.duskView.go(i),i)
  assert(Math.hypot(...a.eye.map((x,k)=>x-preset[i].eye[k]))<.002,'Camera moved from planned coordinates')
  stats=a.stats;delete a.stats
  assert(!a.webgl&&!a.lost&&!a.errors.length&&a.triangles>0,JSON.stringify(a).slice(0,400))
  const save=resolve(dir,'view-'+i+'.jpg')
  const bytes=await tab.screenshot({path:save,quality:96,timeout:45000})
  assert(bytes.length>1500)
  frames.push({...a,sha256:createHash('sha256').update(bytes).digest('hex')})
  console.log(i,a.triangles,a.draws,bytes.length)
 }
 const environments={}
 if(probes)for(const id of ['low','high']){
  const info=await tab.evaluate(id=>window.duskView.probe(id),id)
  const {data,peak,brightest}=packEnvironment(info)
  write(resolve(dir,id+'.hdr'),data)
  environments[id]={peak,brightest,sha256:createHash('sha256').update(data).digest('hex')}
 }
 assert(!net.length&&!errors.length)
 write(resolve(dir,'qa.json'),JSON.stringify({...(probes?{environments}:{}),plate:process.env.PLATE==='1',source:createHash('sha256').update(read(src)).digest('hex'),frames,stats,net,errors},null,2))
}finally{await browser.close()}
