// No browser dependency. Exercise the checked-in launcher with inert doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {runInNewContext} from 'node:vm'
import {checkBrowserSource,checkGameBrowser} from '../tools/check-game-browser.mjs'
import gameBrowser from '../lib/game-browser.cjs'

const audit=checkGameBrowser()
test('each browser tool imports the verified helper before creating a page',()=>{
  const entries=audit.tools.filter(item=>item.file.startsWith('tools/'))
  assert.ok(audit.files>entries.length)
  for(const name of ['browser','capture-dusk','check-inspection','finish-trace','match-look','measure-lod','street-example']){
    const file='tools/'+name+'.mjs'
    assert.equal(entries.find(item=>item.file===file)?.launches,1,file)
  }
})

test('the static gate catches accidental direct, mixed and persistent launches',()=>{
  const check=src=>checkBrowserSource('tools/probe.mjs',src)
  const guarded="import gameBrowser from '../lib/game-browser.cjs'\nawait gameBrowser."+'launch(engine, {})'
  assert.equal(check(guarded),1)
  const call=method=>'await other.'+method+'()'
  for(const bad of [
    'launch','launchPersistentContext','connectOverCDP','bringToFront','protect','launch_persistent_context',
  ])assert.throws(()=>check(guarded+'\n'+call(bad)),/Direct browser/)
  for(const src of [guarded.replace('../lib/','../other/'),guarded.split('\n')[1],
    'await chromium['+JSON.stringify('launch')+']()',call('newPage'),'import x from "play'+'wright-core"',
    'const { '+'launch } = chromium',guarded+'\nconst args=["--'+'kiosk"]',
    guarded+'\nconst options={headless:'+'false}'])assert.throws(()=>check(src))
})

function fakeEngine(fault){
  const log=[],contexts=[]
  const chromium={
    async launch(options){
      log.push(['engine',options])
      return {
        async newContext(config){
          const row={log:[],config}
          contexts.push(row)
          const event=k=>{row.log.push(k);if(k===fault)throw Error('failed '+k)}
          return {
            async exposeBinding(key,abort){
              assert.equal(key,'__abortGameTest')
              event('binding')
              row.abort=abort
            },
            async addInitScript(fn){
              event('guard')
              assert.equal(fn,gameBrowser.simulatePointerLock)
            },
            async newPage(){event('page');return new EventEmitter()},
            async close(){event('closed')}
          }
        }
      }
    }
  }
  return {log,contexts,chromium}
}

test('protection precedes every page and preserves per-context options',async()=>{
  const {chromium,contexts,log}=fakeEngine()
  const browser=await gameBrowser.launch(chromium,{headless:Boolean(0),channel:'chrome'})
  assert.deepEqual(log,[['engine',{headless:true,channel:'chrome',devtools:false}]])
  const ctx=await browser.newContext({offline:true})
  assert.deepEqual(contexts[0].log,['binding','guard'])
  await ctx.newPage()
  await ctx.newPage()
  assert.deepEqual(contexts[0].log,['binding','guard','page','page'])
  const page=await browser.newPage({offline:true,hasTouch:true})
  assert.deepEqual(contexts[1].log,['binding','guard','page'])
  assert.deepEqual(contexts[1].config,{offline:true,hasTouch:true})
  page.emit('close')
  assert.equal(contexts[1].log.at(-1),'closed')
  await contexts[0].abort()
  assert.equal(contexts[0].log.at(-1),'closed')
})

test('failure closes the disposable context before input is possible',async()=>{
  for(const step of ['binding','guard','page']){
    const {chromium,contexts}=fakeEngine(step)
    const browser=await gameBrowser.launch(chromium)
    await assert.rejects(browser.newPage({offline:true}),new RegExp('failed '+step))
    const stages=['binding','guard','page']
    assert.deepEqual(contexts[0].log,[...stages.slice(0,stages.indexOf(step)+1),'closed'])
  }
})

test('unsafe launch options never reach the engine',async()=>{
  const {chromium,log}=fakeEngine()
  const blocked=['kiosk','start-fullscreen','app=test','user-data-dir=test'].map(s=>({args:['--'+s]}))
  for(const options of [{devtools:Boolean(1)},...blocked]){
    await assert.rejects(async()=>{await gameBrowser.launch(chromium,options)},/Unsafe/)
  }
  assert.deepEqual(log,[])
})

// Create fresh prototypes for each synthetic document. The VM has no
// Playwright or native DOM. Pending change events run only when flushed.
function realm(conflict=false){
  class Element {}
  class HTMLElement extends Element {}
  class HTMLCanvasElement extends HTMLElement {}
  class SVGElement extends Element {}
  class Document extends EventTarget {}
  const document=new Document(),window=new EventTarget(),pending=[],log=[]
  const canvas=Object.assign(new HTMLCanvasElement(),{ownerDocument:document,isConnected:true})
  const trip=()=>{throw Error('Unexpected host call')}
  Object.defineProperty(Element.prototype,'requestPointerLock',{value:trip,configurable:!conflict})
  HTMLCanvasElement.prototype.webkitRequestPointerLock=trip
  window.stop=()=>log.push('stopped')
  window.__abortGameTest=()=>log.push('aborted')
  document.addEventListener('pointerlockchange',()=>log.push(document.pointerLockElement?'acquire':'release'))
  const globals={window,document,Element,HTMLElement,HTMLCanvasElement,SVGElement,Document,
    Event,DOMException,setTimeout:fn=>pending.push(fn)}
  const install=()=>runInNewContext('('+gameBrowser.simulatePointerLock.toString()+')()',globals)
  return {window,document,canvas,log,install,flush(){while(pending.length)pending.shift()()}}
}

test('a conflicting descriptor stops the realm and invokes the close binding',()=>{
  const env=realm(true)
  assert.throws(env.install)
  assert.deepEqual(env.log,['stopped','aborted'])
  assert.equal(env.window.__MH_NO_NATIVE_POINTER__,undefined)
})

test('separate documents simulate lock, all aliases, Escape and lifecycle release',async()=>{
  const a=realm(),b=realm()
  a.install()
  b.install()
  assert.equal(a.window.__MH_NO_NATIVE_POINTER__,true)
  for(const prefix of ['','webkit','moz','ms']){
    const request=prefix?prefix+'RequestPointerLock':'requestPointerLock'
    const release=prefix?prefix+'ExitPointerLock':'exitPointerLock'
    const current=prefix?prefix+'PointerLockElement':'pointerLockElement'
    await a.canvas[request]()
    assert.equal(a.document[current],a.canvas)
    assert.equal(b.document[current],null)
    a.flush()
    a.document[release]()
    a.flush()
    assert.equal(a.document[current],null)
  }
  for(const type of ['keydown','blur','pagehide','visibilitychange']){
    await a.canvas.requestPointerLock()
    a.flush()
    if(type==='visibilitychange'){
      a.document.hidden=true
      a.document.dispatchEvent(new Event(type))
    }else a.window.dispatchEvent(Object.assign(new Event(type),{key:'Escape'}))
    a.flush()
    assert.equal(a.document.pointerLockElement,null)
  }
  assert.deepEqual(a.log,Array(8).fill(['acquire','release']).flat())
  a.canvas.isConnected=false
  await assert.rejects(a.canvas.requestPointerLock(),e=>e.name==='InvalidStateError')
  assert.equal(a.document.pointerLockElement,null)
})
