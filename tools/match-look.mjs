// Local Chrome is used both for the WebGL render and color-managed image decoding.
import gameBrowser from '../lib/game-browser.cjs'
import {readFileSync as read,writeFileSync as write,mkdirSync,statSync} from 'node:fs'
import {resolve,dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {applyLook,decide,describe,error,fit,neutral} from '../lib/match-look.mjs'

const [folder,out,photo,shot='0',...holdouts]=process.argv.slice(2)
const scoreOnly=folder==='--score'
assert(folder&&out&&photo&&(scoreOnly||!((holdouts.length)%2)),'match-look.mjs scene-dir new-dir photo [camera [test-photo test-camera]...] | --score photo image ...')
const ref=path=>{assert(statSync(path).isFile()&&statSync(path).size<=40*1024**2,'Use local photos up to 40 MiB');return read(path)}
const sha=b=>createHash('sha256').update(b).digest('hex')
const {chromium}=await import(pathToFileURL(resolve(process.env.DEPS||'node_modules','playwright-core/index.mjs')))
const args=['--disable-background-networking','--disable-sync','--disable-extensions','--ignore-gpu-blocklist']
if(process.platform==='darwin')args.push('--use-angle=metal')
const browser=await gameBrowser.launch(chromium,{channel:'chrome',headless:true,args})
const viewport={width:1600,height:900}
try{
 const decoder=await browser.newPage({offline:true})
 // Cover crop from the center. Trim the outer 5% to reduce border and credit influence.
 async function measure(bytes){
  const pixels=await decoder.evaluate(async raw=>{
   const image=await createImageBitmap(new Blob([Uint8Array.from(atob(raw),c=>c.charCodeAt(0))]))
   const w=240,h=135,s=Math.max(w/image.width,h/image.height)/.9
   const c=new OffscreenCanvas(w,h).getContext('2d',{colorSpace:'srgb'})
   c.imageSmoothingQuality='high'
   c.drawImage(image,(w-image.width*s)*.5,(h-image.height*s)*.5,image.width*s,image.height*s)
   image.close()
   const d=c.getImageData(0,0,w,h).data,lines=[]
   for(let i=0;i<d.length;i+=4){
    if(d[i+3]<255)throw Error('Use an opaque image without transparency')
    lines.push(String.fromCharCode(d[i],d[i+1],d[i+2]))
   }
   return btoa(lines.join(''))
  },bytes.toString('base64'))
  const rgb=Buffer.from(pixels,'base64')
  return {sha256:sha(bytes),pixels:sha(rgb),sample:describe(rgb),rgb}
 }
 const inspect=({sha256,sample},target)=>({sha256,sample,error:error(sample,target)})
 if(scoreOnly){
  const reference=await measure(ref(out)),images=[]
  for(const file of process.argv.slice(4))images.push(inspect(await measure(ref(file)),reference.sample))
  console.log(JSON.stringify({reference:reference.sha256,images}))
 }else{
  const original=resolve(folder,'dusk.html'),source=read(original,'utf8')
  applyLook(source,neutral) // reject unsupported and previously graded pages
  const tab=await browser.newPage({offline:true,viewport}),failures=[]
  tab.on('pageerror',e=>failures.push(String(e)))
  tab.on('request',request=>{if(/^https?:/i.test(request.url()))failures.push('external request')})
  async function open(url){
   await tab.goto(pathToFileURL(url).href+'?clean&print')
   await tab.waitForFunction(()=>!!(window.duskView||window.duskError),null,{timeout:60000})
   const issue=await tab.evaluate(()=>window.duskError)
   if(issue)throw Error(issue)
   return tab.evaluate(()=>window.duskView.cameras)
  }
  const cameras=await open(original)
  const indexes=[shot,...holdouts.filter((_,i)=>i%2===1)]
  assert(indexes.every(x=>/^\d+$/.test(x)&&cameras[+x]),'Invalid zero-based camera index')
  async function capture(i){
   const a=await tab.evaluate(i=>window.duskView.go(i),+i)
   assert(!a.webgl&&!a.lost&&!a.errors.length&&a.triangles>0,'Bad WebGL frame')
   assert(Math.hypot(...a.eye.map((x,j)=>x-cameras[+i].eye[j]))<.002,'Camera moved')
   const bytes=await tab.screenshot({type:'png',timeout:45000})
   assert.deepEqual(failures,[])
   return {...await measure(bytes),bytes}
  }
  const target=await measure(ref(photo)),originals=[]
  // Fit exactly one view. Holdout references are never available to the optimizer.
  const first=await capture(shot),proposal=fit(first.rgb,target.sample)
  const candidate=applyLook(source,proposal.settings)
  originals.push(first)
  const photos=[target],seen=new Set([target.pixels])
  for(let i=0;i<holdouts.length;i+=2){
   const p=await measure(ref(holdouts[i]))
   assert(!seen.has(p.pixels),'Duplicate photo cannot be a separate test')
   seen.add(p.pixels);photos.push(p)
   originals.push(await capture(holdouts[i+1]))
  }
  mkdirSync(dirname(resolve(out)),{recursive:true})
  mkdirSync(resolve(out))
  const save=(name,bytes)=>write(resolve(out,name),bytes,{flag:'wx'})
  // Render the proposed viewer before committing it. Re-read real pixels from Chrome.
  const url=pathToFileURL(original).href
  await tab.route(url+'?clean&print',route=>route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:candidate}))
  await open(original)
  assert(await tab.locator('#cw-match').count()===1,'Candidate filter missing')
  const trial=await capture(shot)
  const decision=decide(first.sample,trial.sample,target.sample),accepted=decision==='accepted'
  const selected=accepted?candidate:source,records=[]
  for(let i=0;i<indexes.length;i++){
   const before=originals[i],after=accepted?(i===0?trial:await capture(indexes[i])):before
   const target=photos[i],prefix=i?'test-'+i+'-':''
   save(prefix+'before.png',before.bytes);save(prefix+'after.png',after.bytes)
   const b=inspect(before,target.sample),a=inspect(after,target.sample)
   records.push({role:i?'test':'fit',camera:+indexes[i],pose:cameras[+indexes[i]],prefix,
    photo:{sha256:target.sha256,sample:target.sample},before:b,after:a,
    improvementPercent:b.error?+(100*(b.error-a.error)/b.error).toFixed(2):null})
  }
  const report={source:sha(source),output:sha(selected),browser:browser.version(),viewport,accepted,decision,
   metric:'Mean absolute difference of seven display statistics in three horizontal bands, RGB levels',
   proposal:{...proposal,actual:inspect(trial,target.sample)},settings:accepted?proposal.settings:neutral,records}
  save('dusk.html',selected);save('match.json',JSON.stringify(report,null,2)+'\n')
  console.log(JSON.stringify({accepted,decision,settings:report.settings,views:records.map(r=>({
   role:r.role,camera:r.camera,before:r.before.error,after:r.after.error,improvementPercent:r.improvementPercent}))}))
 }
}finally{await browser.close()}
