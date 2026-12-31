// The page carries the exact GLBs exported to disk, not separate visual proxies.
import {readFileSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
import {createHash} from 'node:crypto'

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const script=s=>s.replace(/<\/script/gi,'<\\/script')

export function lodViewer(buffers,credit=''){
 if(!Array.isArray(buffers)||buffers.length!==3)throw Error('Expected all three LOD files')
 if(typeof credit!=='string')throw Error('Expected a credit string')
 const files=buffers.map((b,i)=>{
  if(!Buffer.isBuffer(b)||b.length<28||b.toString('ascii',0,4)!=='glTF'||b.readUInt32LE(4)!==2||b.readUInt32LE(8)!==b.length)throw Error('Invalid LOD '+i+' GLB')
  return {level:i,sha256:createHash('sha256').update(b).digest('hex'),bytes:b.length,data:gzipSync(b,{level:4}).toString('base64')}
 })
 const three=read('vendor/dusk-three.mjs')
 if(!three.includes(read('vendor/THREE-LICENSE.txt').trim()))throw Error('Missing Three.js notice')
 return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>City Workbench · Detail study</title>
<!--
${read('LICENSE')}
-->
<style>
:root{color-scheme:dark;font:14px/1.3 system-ui,sans-serif;color:#edf3fe}
body{overflow:hidden;background:radial-gradient(ellipse at 50% 52%,#223143,#101927 61%,#090e16);margin:0}
#stage{display:block;width:100vw;height:100dvh;touch-action:none;cursor:grab}
#stage:active{cursor:grabbing}
nav,#panels,footer,#status{position:fixed;left:0;right:0;pointer-events:none}
nav{top:15px;display:flex;justify-content:center;gap:5px;flex-wrap:wrap}
button{background:#101927c9;color:#cfdce9;border:1px solid #8dabca41;border-radius:8px;font:inherit;padding:8px 13px;pointer-events:auto;cursor:pointer}
button:hover{border-color:#9fc7ea}
button[aria-pressed=true]{color:#142032;background:#9eeadd}
button:disabled{cursor:progress;opacity:.6}
#panels{inset:0;display:flex}
article{flex:1;display:flex;flex-direction:column;justify-content:end;align-items:center;padding-bottom:max(30px,5.3vh);font:500 13px/1.45 ui-monospace,monospace;color:#d9e3f0;font-variant-numeric:tabular-nums;box-sizing:border-box;text-shadow:0 1px 4px #0c111b}
article+article{box-shadow:inset 1px 0 #a6bed628}
strong{font:600 20px/1.45 system-ui,sans-serif;letter-spacing:1px;color:#9eeadd}
#status{top:12%;text-align:center;background:#0a1523e6;width:fit-content;max-width:90%;margin:auto;padding:8px 16px;border-radius:9px}
footer{bottom:5px;font-size:clamp(10px,1vw,16px);text-shadow:0 1px 4px black;left:12px;right:12px;text-align:right;overflow-wrap:anywhere}
[hidden],.clean #panels,.clean nav{display:none!important}
@media(max-width:730px){nav{gap:3px;top:8px}button{font-size:12px;padding:7px}article{font-size:11px}strong{font-size:16px}}
@media(max-width:410px){article{font-size:10px}strong{font-size:14px}footer{text-align:center}nav{padding-inline:8px}}
@media(max-height:570px){nav{top:4px}button{padding:4px 7px;font-size:12px}article{padding-bottom:18px;font-size:10px;line-height:1.15}strong{font-size:13px}}
</style>
<canvas id="stage" aria-label="Drag to rotate, pinch or scroll to zoom"></canvas>
<div id="panels"></div>
<nav aria-label="Detail controls">
<button data-mode="compare">Compare</button><button data-mode="auto">Auto</button>
<button data-mode="0">LOD 0</button><button data-mode="1">LOD 1</button><button data-mode="2">LOD 2</button>
<button id="wire">Wire</button><button id="home">Reset</button><button id="measure">Measure</button>
</nav>
<div id="status" role="status">Loading geometry…</div><footer>${escape(credit)}</footer>
<script type="application/json" id="files">${JSON.stringify(files)}</script>
<script type="text/plain" id="three">${script(three)}</script>
<script type="module">
${script(read('renderer/lod-view.mjs'))}
const runtime=URL.createObjectURL(new Blob([document.getElementById('three').textContent],{type:'text/javascript'}))
try{
 await startLod(await import(runtime))
}catch(error){
 window.lodError=String(error)
 const status=document.getElementById('status')
 status.textContent=String(error)
 status.hidden=false
 console.error(error)
}finally{URL.revokeObjectURL(runtime)}
</script></html>`
}
