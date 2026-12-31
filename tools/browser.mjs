import gameBrowser from '../lib/game-browser.cjs'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const {chromium}=await import(pathToFileURL(resolve(process.env.DEPS||'node_modules','playwright-core/index.mjs')))
const browser=await gameBrowser.launch(chromium,{channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader','--disable-background-networking','--disable-sync','--disable-extensions']})
const errors=[],net=[],frames=[]
try{
 const p=await browser.newPage({offline:true,viewport:{width:1500,height:1020}})
 p.setDefaultTimeout(26000)
 p.on('pageerror',e=>{errors.push(String(e));console.error(String(e).slice(0,300))})
 p.on('console',m=>{if(m.type()==='error'){errors.push(m.text());console.error(m.text().slice(-360))}})
 p.on('request',r=>{if(/^https?:/.test(r.url()))net.push(r.url())})
 const path=pathToFileURL(resolve('dist/city.html')).href
 const report=JSON.parse(readFileSync('dist/report.json'))
 const expected=report.triangles
 mkdirSync('review/preview',{recursive:true})
 const snap=async(i,name)=>{
  const a=await p.evaluate(i=>cityView.go(i),i)
  assert(!a.webgl&&!a.lost&&!a.errors.length&&a.triangles===expected)
  const tones=await p.evaluate(()=>{
   const c=document.createElement('canvas');c.width=80;c.height=55
   const ctx=c.getContext('2d');ctx.drawImage(document.querySelector('canvas'),0,0,80,55)
   const data=ctx.getImageData(0,0,80,55).data
   return new Set(data.filter((x,i)=>i%4===1)).size
  })
  assert(tones>20,'Empty canvas')
  frames.push({name,tones,triangles:a.triangles,view:a.view})
  if(name)await p.screenshot({path:'review/preview/'+name+'.jpg',quality:94})
 }
 await p.goto(path+'?clean=1');await p.waitForFunction(()=>window.cityView)
 await snap(-1,'district')
 const offset=report.asset?1:0
 if(offset)await snap(0,'landmark')
 await snap(offset,'harbour');await snap(1+offset);await snap(2+offset)
 await p.goto(path);await p.waitForFunction(()=>window.cityView)
 await p.click('.switch');await p.click('#views button:nth-child(3)')
 const start=await p.evaluate(()=>cityView.inspect())
 assert.equal(start.selected,1)
 await p.mouse.move(650,490);await p.mouse.down();await p.mouse.move(732,510,{steps:4});await p.mouse.up()
 await p.mouse.wheel(0,-160)
 await p.waitForFunction(v=>{const a=cityView.inspect().view;return v.az!==a.az&&v.d>a.d},start.view)
 await p.setViewportSize({width:390,height:844})
 await snap(-1)
 await p.click('.switch');await p.click('#views button:nth-child(2)')
 assert.equal(await p.evaluate(()=>cityView.inspect().selected),0)
 assert.deepEqual(net,[]);assert.deepEqual(errors,[])
 writeFileSync('review/browser-review.json',JSON.stringify({browser:browser.version(),frames,errors,net,manifest:JSON.parse(readFileSync('dist/manifest.json'))},null,2)+'\n')
 console.log('OK',frames.length,'frames, no network requests; orbit, zoom, responsive preset picker')
}finally{await browser.close()}
