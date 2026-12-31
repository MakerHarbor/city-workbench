// Static only. Never import a scene or a browser when checking entry points.
import {createHash} from 'node:crypto'
import {readFileSync,readdirSync} from 'node:fs'
import {join,relative,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'

const here=fileURLToPath(import.meta.url),root=resolve(here,'../..')
const trusted='lib/game-browser.cjs'
const digest='552a74ed2b87523e99cc8f4def5496cb84ff3ab97349295a77f1484b9e69ff50'
const fail=(file,message)=>{throw Error(file+' – '+message)}

// Enforce a small launch convention in our own sources. This is a review
// aid for ordinary API calls, not a sandbox for untrusted scripts.
export function checkBrowserSource(file,src){
  const from=relative(resolve(root,file,'..'),resolve(root,trusted)).split(sep).join('/')
  const path=from.startsWith('.')?from:'./'+from
  const imports=[...src.matchAll(/^\s*import\s+gameBrowser\s+from\s+['"]([^'"]+)['"]/gm)]
  const approved=imports.length===1&&imports[0][1]===path
  const raw=src.replace(/\[\s*['"](launch|connect|launchPersistentContext|connectOverCDP|bringToFront)['"]\s*\]/g,'.$1')
  const code=raw.replace(/([.?])\s*\/\*[^\r\n]*?\*\//g,'$1 ').replace(/\?\./g,'.')
  const launches=[...code.matchAll(/\bawait\s+gameBrowser\s*\.\s*launch\s*\(/g)].length
  if((launches||/\bplaywright(?:-core)?\b|\.\s*(?:newPage|newContext|new_page|new_context)\s*\(/i.test(code))&&(!approved||!launches))
    fail(file,'Import the local guard and await its launch function')
  const rest=code.replace(/\bawait\s+gameBrowser\s*\.\s*launch\s*\(/g,'(')
  const calls=file==='tools/test-surface.py'?rest.replace(/\bself[.]launch\(/g,'('):rest
  if(/\.\s*launch\b|\{\s*launch\b/.test(calls)||
     /\b(?:chromium|firefox|webkit|browserType)\s*\.\s*connect\b|\.\s*(?:launchPersistentContext|launch_persistent_context|connectOverCDP|connect_over_cdp|bringToFront|bring_to_front|protect)\b/.test(rest)||
     /(?:['"\s])(?:puppeteer|selenium|pyautogui)\b/i.test(rest))
    fail(file,'Direct browser control or another driver')
  if(/\b(?:headless\s*[:=]\s*false|devtools\s*:\s*true)\b|--(?:kiosk|start-fullscreen|app|user-data-dir|remote-debugging-port)(?:\b|=)/i.test(rest))
    fail(file,'Unsafe browser options')
  return launches
}

export function checkGameBrowser(){
  const actual=createHash('sha256').update(readFileSync(join(root,trusted))).digest('hex')
  if(actual!==digest)fail(trusted,'Unexpected pointer isolation source. Stop before launching')
  const tools=[],files=[]
  function walk(file){
    for(const entry of readdirSync(join(root,file),{withFileTypes:true})){
      if(entry.name==='node_modules')continue
      const ref=file+'/'+entry.name
      if(entry.isSymbolicLink())fail(ref,'Linked executable tree')
      if(entry.isDirectory())walk(ref)
      else if(ref!==trusted&&/\.(?:[cm]?[jt]s|py|ps1)$/.test(ref))files.push(ref)
    }
  }
  for(const dir of ['tools','test','lib','renderer'])walk(dir)
  files.push('city.mjs')
  for(const file of files.sort()){
    const launches=checkBrowserSource(file,readFileSync(join(root,file),'utf8'))
    if(launches)tools.push({file,launches})
  }
  if(!tools.length)fail('tools','Missing browser launch coverage')
  return {files:files.length,guard:trusted,sha256:actual,tools}
}

if(process.argv[1]&&resolve(process.argv[1])===here)
  console.log(JSON.stringify(checkGameBrowser()))
