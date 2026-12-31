// Explicit opt-in. No scene code, server, network, saved profile or native lock.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {checkGameBrowser} from '../tools/check-game-browser.mjs'
import gameBrowser from '../lib/game-browser.cjs'

const enabled=process.env.CW_GAME_BROWSER_CHECK==='1'

// This is the first script in every in-memory response. Inspect descriptor
// identity before testing the shim. A missing marker closes the context.
function entry(){
  const inspect=(prototype,name)=>Object.getOwnPropertyDescriptor(prototype,name)
  const marker=inspect(window,'__MH_NO_NATIVE_POINTER__')
  const request=inspect(Element.prototype,'requestPointerLock')
  const release=inspect(Document.prototype,'exitPointerLock')
  const source=fn=>typeof fn==='function'&&!Function.prototype.toString.call(fn).includes('[native code]')
  const valid=marker?.value===true&&!marker.writable&&!marker.configurable&&
    source(request?.value)&&!request.writable&&!request.configurable&&
    source(release?.value)&&!release.writable&&!release.configurable&&
    document.pointerLockElement===null&&['webkit','moz','ms'].every(prefix=>
      Element.prototype[prefix+'RequestPointerLock']===request.value&&
      Document.prototype[prefix+'ExitPointerLock']===release.value&&
      document[prefix+'PointerLockElement']===null)
  if(!valid){
    window.stop()
    window.__abortGameTest?.()
    throw Error('Document was not isolated at script start')
  }
  window.__earlyGuard=location.pathname
}

test('headless contexts isolate navigation, nested frames and popups before script execution',{
  skip:enabled?false:'Set CW_GAME_BROWSER_CHECK=1 for the offline browser fixture',timeout:45000
},async()=>{
  checkGameBrowser()
  const driver=resolve(process.env.DEPS||'node_modules','playwright-core/index.mjs')
  const {chromium}=await import(pathToFileURL(driver))
  const channel=process.env.CW_CHROME?{executablePath:process.env.CW_CHROME}:{channel:'chrome'}
  const browser=await gameBrowser.launch(chromium,{...channel,args:[
    '--disable-background-networking','--disable-extensions','--disable-sync','--disable-gpu'
  ]})
  try{
    const context=await browser.newContext({offline:true,serviceWorkers:'block',acceptDownloads:false})
    const main='http://fixture.invalid',child='http://child.invalid'
    const docs=new Map([
      [main+'/start','<iframe src="/frame"></iframe>'],
      [main+'/frame','<iframe src="'+child+'/nested"></iframe>'],
      [child+'/nested',''],[main+'/popup','<iframe src="'+child+'/nested"></iframe>'],
      [main+'/next','']
    ])
    const errors=[]
    context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)))
    await context.route('**/*',r=>{
      const url=r.request().url()
      if(!docs.has(url))return r.abort('blockedbyclient')
      return r.fulfill({contentType:'text/html',body:
        '<!doctype html><script>('+entry.toString()+')()</script>'+docs.get(url)})
    })
    const prove=async(p,expected)=>{
      await p.waitForLoadState('load')
      const actual=await Promise.all(p.frames().map(f=>f.evaluate(()=>window.__earlyGuard)))
      assert.deepEqual(actual.sort(),expected.slice().sort())
      assert.deepEqual(errors,[])
    }
    const page=await context.newPage()
    await page.goto(main+'/start')
    await prove(page,['/start','/frame','/nested'])
    const opened=page.waitForEvent('popup')
    await page.evaluate(()=>{window.open('/popup','_blank')})
    const popup=await opened
    await popup.waitForURL(main+'/popup')
    await prove(popup,['/popup','/nested'])
    await popup.close()
    await page.goto(main+'/next')
    await prove(page,['/next'])
    await page.reload()
    await prove(page,['/next'])
    await context.close()
  }finally{await browser.close()}
})
