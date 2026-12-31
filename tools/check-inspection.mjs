// Optional offline Chrome test of the bundled waterfront, including real UI.
import gameBrowser from '../lib/game-browser.cjs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {mkdirSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const {chromium}=await import(pathToFileURL(resolve(process.env.DEPS||'node_modules','playwright-core/index.mjs')))
const [dir='dist-waterfront',out='inspection']=process.argv.slice(2)
mkdirSync(out,{recursive:true})
const browser=await gameBrowser.launch(chromium,{channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync','--disable-extensions','--ignore-gpu-blocklist',...(process.platform==='darwin'?['--use-angle=metal']:[])]})
const errors=[],net=[],shots={}
try{
 const p=await browser.newPage({offline:true,viewport:{width:1280,height:720}})
 p.on('pageerror',e=>errors.push(String(e)))
 p.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,500))})
 p.on('request',r=>{if(/^https?:/.test(r.url()))net.push(r.url())})
 const src=pathToFileURL(resolve(dir,'dusk.html')).href
 const open=async suffix=>{
  await p.goto(src+suffix)
  await p.waitForFunction(()=>window.duskView||window.duskError,null,{timeout:60000})
  assert.equal(await p.evaluate(()=>window.duskError),undefined)
 }
 async function snap(name){
  const state=await p.evaluate(()=>window.duskView.inspect())
  assert(!state.webgl&&!state.lost&&!state.errors.length&&state.triangles>0)
  const data=await p.screenshot({path:resolve(out,name+'.jpg'),quality:96})
  shots[name]={layer:state.layer,eye:state.eye,target:state.target,fov:state.fov,hash:createHash('sha256').update(data).digest('hex')}
 }
 await open('?shot=1')
 const press=async label=>p.getByRole('button',{name:label,exact:true}).click()
 await p.click('summary')
 await press('Inspect landmark layers')
 await snap('controls')
 await press('Material IDs')
 await p.locator('input[type=range]').focus()
 await p.keyboard.press('ArrowRight')
 assert.equal(await p.evaluate(()=>duskView.inspect().layer.split),.501)
 await p.setViewportSize({width:390,height:844})
 await p.waitForFunction(()=>document.querySelector('#analysis canvas').width===world.width)
 await snap('mobile')
 await press('Final look')
 await p.click('summary');await press('Show structural frame')
 await p.click('summary');await press('Inspect landmark layers')
 await p.keyboard.press('Escape')
 assert.equal(await p.evaluate(()=>duskView.inspect().layer.mode),'final')
 await p.setViewportSize({width:1280,height:720})
 await open('?clean&print&shot=1')
 await snap('original')
 for(const mode of ['wire','normals','slots','roughness','final']){
  await p.evaluate(m=>duskView.inspectLayer(m,1),mode)
  await snap(mode)
  assert.deepEqual(shots[mode].eye,shots.original.eye)
  assert.deepEqual(shots[mode].target,shots.original.target)
  assert.equal(shots[mode].fov,shots.original.fov)
 }
 assert.equal(shots.final.hash,shots.original.hash)
 assert.equal(new Set(['wire','normals','slots','roughness','final'].map(k=>shots[k].hash)).size,5)
 await p.evaluate(()=>duskView.inspectLayer('slots',.5))
 await snap('split')
 await p.evaluate(()=>duskView.go(4))
 await snap('reverse')
 await p.evaluate(()=>duskView.reveal(0))
 await snap('structure')
 assert.equal(shots.structure.layer.mode,'final')
 assert.deepEqual(net,[]);assert.deepEqual(errors,[])
 writeFileSync(resolve(out,'qa.json'),JSON.stringify({browser:browser.version(),shots,net,errors},null,2)+'\n')
 console.log('Verified UI, mobile viewport, distinct passes, reverse view and exact beauty restoration')
}finally{await browser.close()}
