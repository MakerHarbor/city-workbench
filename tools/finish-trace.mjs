// Composite only unobstructed, registered views. The WebGL plate carries
// the district. Cycles supplies the actual transparent landmark layer.
import gameBrowser from '../lib/game-browser.cjs'
import {readFileSync as read,writeFileSync as write,mkdirSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const [scene,plate,rays,out]=process.argv.slice(2)
const json=f=>JSON.parse(read(f))
const hash=b=>createHash('sha256').update(b).digest('hex')
const qa=json(plate+'/qa.json'),trace=json(rays+'/trace.json'),report=json(scene+'/dusk.json')
assert.equal(qa.plate,true,'Render a separate blank plate with PLATE=1')
assert.equal(hash(read(scene+'/dusk.html')),qa.source)
assert.equal(hash(read(scene+'/landmarks.glb')),trace.source)
assert.equal(report.structureTriangles,trace.triangles)
const {chromium}=await import(pathToFileURL(resolve(process.env.DEPS||'node_modules','playwright-core/index.mjs')))
const browser=await gameBrowser.launch(chromium,{channel:'chrome',headless:true,args:['--disable-background-networking','--disable-extensions','--disable-sync']})
const outputs=[]
try{
 const tab=await browser.newPage({offline:true})
 mkdirSync(out,{recursive:true})
 for(const {camera:i,shot,sha256,environment,probeSha256,viewer} of trace.records){
  if(environment){
   assert.equal(viewer,qa.source)
   assert.equal(probeSha256,qa.environments[environment].sha256)
   assert.equal(hash(read(plate+'/'+environment+'.hdr')),probeSha256)
  }
  const frame=qa.frames.find(o=>o.index===i)
  assert.equal(shot.fov,frame.fov)
  for(const key of ['eye','target'])assert.ok(shot[key].every((v,k)=>Math.abs(v-frame[key][k])<.0001))
  const bg=read(plate+'/view-'+i+'.jpg'),model=read(rays+'/ray-'+i+'.png')
  assert.equal(hash(bg),frame.sha256);assert.equal(hash(model),sha256)
  const result=await tab.evaluate(async files=>{
   const [city,layer]=await Promise.all(files.slice(0,2).map(async s=>{
    const pic=new Image();pic.src=s;await pic.decode();return pic
   }))
   if(city.width!==layer.width||city.height!==layer.height)throw Error('Mismatched ray pass')
   const c=document.createElement('canvas');c.width=city.width;c.height=city.height
   const ctx=c.getContext('2d')
   ctx.drawImage(city,0,0);ctx.drawImage(layer,0,0)
   ctx.shadowColor='#010409';ctx.shadowBlur=5;ctx.fillStyle='#ffffffeb';ctx.textAlign='right'
   ctx.font=Math.max(11,Math.min(18,c.width*.0078))+'px system-ui'
   ctx.fillText(files[2],c.width*.987,c.height*.983)
   return c.toDataURL('image/jpeg',.975).split(',')[1]
  },['data:image/jpeg;base64,'+bg.toString('base64'),'data:image/png;base64,'+model.toString('base64'),report.credit])
  const bytes=Buffer.from(result,'base64')
  write(out+'/view-'+i+'.jpg',bytes)
  outputs.push({camera:i,sha256:hash(bytes),plate:frame.sha256,layer:sha256})
 }
 write(out+'/passes.json',JSON.stringify({trace,webgl:qa.source,outputs},null,2)+'\n')
}finally{await browser.close()}
