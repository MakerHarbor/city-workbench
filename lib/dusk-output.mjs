import fs from 'node:fs'
import {gzipSync} from 'node:zlib'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {stageDusk} from './dusk.mjs'
import {demo} from './example.mjs'
const sha=b=>createHash('sha256').update(b).digest('hex')
const local=p=>fs.readFileSync(new URL('../'+p,import.meta.url))
const base64=b=>b.toString('base64')
const title=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
export function viewer(stage,opts){
 const info=opts.creditUrl
 if(info&&(typeof info!=='string'||!info.startsWith('https://')||!stage.credit))throw Error('Credit link needs a visible label and an HTTPS URL')
 const creditUrl=info?title(new URL(info).href).replaceAll('"','&quot;'):null
 const data=gzipSync(JSON.stringify(stage),{level:5}),script=local('vendor/dusk-three.mjs').toString().replace(/<\/script/gi,'<\\/script')
 return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title(opts.title||'City Workbench · Dusk')}</title>
<!--
${local('LICENSE')}
-->
<style>
 :root{color-scheme:dark;font:14px/1.35 system-ui,sans-serif}body{margin:0;color:#fafafa;background:#101a28}
 #world{display:block;width:100vw;height:100dvh;touch-action:none}
 details{position:fixed;left:22px;top:22px;max-width:calc(100% - 44px);background:#07111ccb;border:1px solid #fff3;border-radius:16px;backdrop-filter:blur(19px);box-shadow:0 12px 24px #07101c22}
 summary{cursor:pointer;list-style:none;padding:12px 17px;display:flex;gap:20px;align-items:center;justify-content:space-between;font-weight:550}
 summary::-webkit-details-marker{display:none}summary:after{content:"";width:7px;height:7px;border-bottom:1.6px solid;border-right:1.6px solid;transform:rotate(45deg);margin-bottom:4px}
 details[open] summary:after{transform:rotate(225deg);margin-top:8px}
 #places{padding:0 6px 6px;max-height:65vh;overflow:auto}
 button{display:block;font:inherit;color:#d7dfe9;text-align:left;padding:12px;width:100%;cursor:pointer;white-space:pre;background:none;border:none;border-radius:10px}
 button:hover,button[aria-pressed=true]{color:white;background:#d9f3ff22}
 a footer{cursor:pointer;pointer-events:auto}footer{position:fixed;right:1.3%;bottom:1.7%;pointer-events:none;font-size:clamp(10px,.78vw,18px);text-shadow:0 1px 3px #000,0 0 4px #000b;max-width:94%;color:#ffffffdb}
 #loading{position:fixed;left:6%;bottom:10%}
 #analysis{position:fixed;inset:0;pointer-events:none}
 #analysis canvas{width:100%;height:100%}
 .rule{position:absolute;top:0;bottom:0;width:1px;background:#ffd698;box-shadow:0 0 3px #33201099}
 .compare{pointer-events:auto;position:absolute;left:50%;bottom:max(46px,8%);transform:translateX(-50%);width:max-content;max-width:92vw;background:#07111ce8;border:1px solid #fff3;border-radius:15px;padding:8px}
 .tabs{display:flex;justify-content:center;flex-wrap:wrap;gap:3px}
 .tabs button{width:auto;font-size:13px;padding:8px 11px}
 .tabs button[aria-pressed=true]{background:#ffcf8e;color:#131f2c;font-weight:600}
 .compare input{box-sizing:border-box;display:block;width:95%;margin:6px auto;height:24px;cursor:ew-resize;accent-color:#ffcf8e}
 @media(max-width:580px){.tabs button{font-size:12px;padding:6px 8px}}
</style>
<canvas id="world"></canvas><details><summary><span id="label">Views</span></summary><div id="places"></div></details>
${creditUrl?'<a target="_blank" rel="noopener noreferrer" href="'+creditUrl+'"><footer></footer></a>':'<footer></footer>'}<span id="loading">Preparing district…</span>
<script type="application/octet-stream" id="district-data">${base64(data)}</script>
<script type="module">${script}</script></html>`
}
export async function renderDusk(cmd,file,flags,version){
 const out=path.resolve(flags.out),inputs={}
 const read=(key,p,limit=70)=>{
  if(!p)return
  if(fs.statSync(p).size>limit*1048576)throw Error('Oversized '+key)
  const data=fs.readFileSync(p);inputs[key]=sha(data);return JSON.parse(data)
 }
 const district=file==='demo'?{...demo(),terrain:undefined}:read('geojson',file)
 const look=read('look',flags.look)??{}
 const layers=Object.fromEntries(['background','land','extras','relief'].map(k=>[k,read(k,flags[k])]))
 let binary,structures
 if(flags.structures){
  if(flags.extras||look.replace?.length)throw Error('Generated structures choose their own replacements. Remove extras and look.replace.')
  const {compileStructures,blockingMesh}=await import('./structures.mjs')
  const {structureGlb}=await import('./structure-glb.mjs')
  const result=await compileStructures(district,read('structures',flags.structures),layers.land)
  layers.extras=result.extras
  layers.blocker=blockingMesh(layers.extras,new Set([district,layers.background].flatMap(c=>(c?.features??[]).map(f=>String(f.id)))))
  look.replace=result.replace
  structures=result.details
  binary=structureGlb(layers.extras,look.credit)
 }
 const {stage,report}=stageDusk(district,{...layers,look,assume:Number(flags['assume-height'])})
 if(structures){
  report.structures=structures
  report.occlusion='generated triangles'
  report.structureTriangles=layers.blocker.triangles.length
  if(report.structureTriangles!==structures.reduce((s,item)=>s+item.triangles,0))throw Error('Mismatched structure triangles')
 }
 const sky=local('assets/dusk.hdr')
 stage.sky=base64(sky)
 report.engine='City Workbench '+version+' dusk'
 report.inputs={...inputs,sky:sha(sky),runtime:sha(local('vendor/dusk-three.mjs'))}
 const html=viewer(stage,look)
 const data=JSON.stringify(report,null,2)+'\n'
 if(fs.existsSync(out)){
  if(fs.lstatSync(out).isSymbolicLink())throw Error('Use an unlinked directory')
  if(fs.readdirSync(out).length){
   if(!fs.existsSync(path.join(out,'dusk-manifest.json')))throw Error('Choose an empty or previous dusk output directory')
   const manifest=JSON.parse(fs.readFileSync(path.join(out,'dusk-manifest.json')))
   if(!binary&&fs.existsSync(path.join(out,'landmarks.glb')))throw Error('Choose a separate output for a scene without generated landmarks')
   if(binary&&fs.existsSync(path.join(out,'landmarks.glb'))&&!manifest.sha256?.['landmarks.glb'])throw Error('Existing user landmark file. Choose a new directory.')
   if(!manifest.engine?.endsWith(' dusk'))throw Error('Choose a fresh dusk directory')
  }
 }
 fs.mkdirSync(out,{recursive:true})
 const stat=fs.statfsSync(out)
 if(stat.bavail*stat.bsize<64*1024**2+Buffer.byteLength(html)+Buffer.byteLength(data)+(binary?.length??0))throw Error('Insufficient free space')
 const manifest={engine:report.engine,sha256:{'dusk.html':sha(html),'dusk.json':sha(data)}}
 const files={'dusk.html':html,'dusk.json':data}
 if(binary){
  files['landmarks.glb']=binary
  manifest.sha256['landmarks.glb']=sha(binary)
 }
 files['dusk-manifest.json']=JSON.stringify(manifest,null,2)
 for(const [name,contents]of Object.entries(files)){
  const p=path.join(out,name),temp=p+'.'+process.pid+'.tmp'
  fs.writeFileSync(temp,contents,{flag:'wx'});fs.renameSync(temp,p)
 }
 if(flags.strict&&report.issues.length)process.exitCode=2
 return summary(report)
}
function summary(report){
 return {engine:report.engine,...report.counts,selected:report.plan.selectedCount,share:report.plan.topShare,issues:report.issues.length,filtered:report.filtered?.length??0,strictPass:!report.issues.length,meshes:report.staticMeshes,structureTriangles:report.structureTriangles}
}
export function verifyDusk(flags){
 const read=file=>fs.readFileSync(path.resolve(flags.out,file))
 const manifest=JSON.parse(read('dusk-manifest.json'))
 for(const name of ['dusk.html','dusk.json'])if(sha(read(name))!==manifest.sha256[name])throw Error('Stale or corrupt '+name)
 const report=JSON.parse(read('dusk.json'))
 if(report.structures){
  const b=read('landmarks.glb')
  if(sha(b)!==manifest.sha256['landmarks.glb']||b.toString('ascii',0,4)!=='glTF'||b.readUInt32LE(8)!==b.length)throw Error('Invalid or changed landmarks.glb')
  const doc=JSON.parse(b.subarray(20,20+b.readUInt32LE(12)).toString())
  const n=doc.meshes.flatMap(m=>m.primitives).reduce((s,p)=>s+doc.accessors[p.indices??p.attributes.POSITION].count/3,0)
  if(n!==report.structureTriangles||doc.meshes.length!==report.staticMeshes)throw Error('Landmark mesh totals differ')
 }
 if(flags.strict&&report.issues.length)process.exitCode=2
 return {...summary(report),manifestVerified:true}
}
