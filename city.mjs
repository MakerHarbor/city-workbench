#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {createHash} from 'node:crypto'
import {gzipSync} from 'node:zlib'
import {demo} from './lib/example.mjs'
import {model} from './lib/scene.mjs'
import {glb} from './lib/glb.mjs'
const here=path.dirname(fileURLToPath(import.meta.url))
const load=file=>fs.readFileSync(path.join(here,file),'utf8')
const digest=b=>createHash('sha256').update(b).digest('hex')
const version=JSON.parse(load('package.json')).version
const usage='node city.mjs spatial district.geojson [--clearance metres] [--strict]\nnode city.mjs lod district.geojson --structures recipe.json [--land surfaces.json] [--credit label] [--lod-id id] [--out dist-lod]\nnode city.mjs verify-lod [--out dist-lod]\nnode city.mjs pipeline district.geojson --structures recipe.json [--land surfaces.json] [--look look.json] [--background horizon.geojson] [--relief grid.json] [--assume-height metres] [--lod-id id] [--clearance metres] [--strict] [--out dist-pipeline]\nnode city.mjs verify-pipeline [--out dist-pipeline] [--strict]\nnode city.mjs demo | build district.geojson | verify   [--out dist] [--assume-height 9] [--landmark model.glb --place east,north,width] [--focus brief.json] [--strict]\nnode city.mjs plan geometry.json | fit photo.json  (JSON on stdout)\nnode city.mjs multiview views.json --before a.glb --after b.glb  (JSON on stdout)\nnode city.mjs check-profile camera.json --before a.glb --after b.glb  (JSON on stdout)\nnode city.mjs profile controls.json --pixels photo.rgb  (JSON on stdout)\nnode city.mjs dusk district.geojson|demo [--look cameras.json] [--land surfaces.json] [--background horizon.geojson] [--extras meshes.json | --structures recipe.json] [--relief grid.json] [--assume-height metres] [--out folder] [--strict]\nnode city.mjs verify-dusk --out folder [--strict]'
const emit=data=>console.log(JSON.stringify(data))
function html(city){
 const payload=gzipSync(JSON.stringify(city),{level:7}).toString('base64')
 const title=city.title.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+'</title><style>html,body{margin:0;background:#e5e9e5}canvas{display:block}#fail{position:absolute;inset:12% 8%;font:18px system-ui;color:#333}</style><body><canvas id="world"></canvas>'+
 '<!-- City Workbench '+version+'\n'+load('LICENSE')+'\nThree.js r180\n'+load('vendor/THREE-LICENSE.txt')+'-->\n<script>'+load('vendor/three.js')+'\n</script><script>\n'+
 '(async()=>{const bytes=Uint8Array.from(atob("'+payload+'"),c=>c.charCodeAt(0));const CITY=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).json();\n'+load('renderer/viewer.js')+
 '\n})().catch(e=>{const node=document.createElement("p");node.id="fail";node.textContent="Scene unavailable · "+e.message;document.body.append(node);console.error(e)})</script></body></html>'
}
async function main(){
 const {values:v,positionals:[cmd,file,...rest]}=parseArgs({allowPositionals:true,options:{clearance:{type:'string'},credit:{type:'string'},'lod-id':{type:'string'},before:{type:'string'},after:{type:'string'},pixels:{type:'string'},structures:{type:'string'},look:{type:'string'},background:{type:'string'},land:{type:'string'},extras:{type:'string'},relief:{type:'string'},focus:{type:'string'},landmark:{type:'string'},place:{type:'string'},out:{type:'string'},'assume-height':{type:'string'},strict:{type:'boolean'},help:{type:'boolean'}}})
 if(v.help||!cmd){console.log(usage);return}
 if(['spatial','lod','verify-lod','pipeline','verify-pipeline'].includes(cmd)){
  const {run}=await import('./lib/pipeline.mjs')
  if(rest.length)throw Error(usage)
  const result=await run(cmd,file,v,version)
  emit(result)
  if(v.strict&&result.strictPass===false)process.exitCode=2
  return
 }
 if(['clearance','credit','lod-id'].some(k=>v[k]!==undefined))throw Error(usage)
 v['assume-height']??='0'
 v.out??=['dusk','verify-dusk'].includes(cmd)?'dist-dusk':'dist'
 if(cmd==='verify-dusk'&&(v.structures||v.look||v.land||v.extras||v.background||v.relief))throw Error('verify-dusk reads an existing output without layer options')
 if(cmd==='check-profile'||cmd==='multiview'){
  if(!v.before||!v.after||!file||rest.length||v.pixels||v.focus||v.landmark||v.structures||v.look||v.background||v.extras||v.relief||v.land||v.place)throw Error(usage)
  const {checkProfile}=await import('./lib/profile-check.mjs')
  for(const path of [file,v.before,v.after])if(fs.statSync(path).size>256*1024*1024)throw Error('Oversized input for check-profile')
  const before=fs.readFileSync(v.before),after=fs.readFileSync(v.after),camera=fs.readFileSync(file)
  const check=cmd==='multiview'?(await import('./lib/multiview.mjs')).checkMultiview:checkProfile
  const result=check({...JSON.parse(camera),before,after})
  emit({...result,inputs:{camera:digest(camera),before:digest(before),after:digest(after)}})
  return
 }
 if(v.before||v.after)throw Error('Use --before and --after with check-profile')
 if(cmd==='profile'){
  if(!v.pixels||!file||rest.length||v.focus||v.landmark||v.structures||v.look||v.background||v.extras||v.relief||v.land)throw Error(usage)
  const {profileFromPhoto}=await import('./lib/profile-photo.mjs')
  const controls=fs.readFileSync(file),spec=JSON.parse(controls)
  if(fs.statSync(v.pixels).size>256*1024*1024)throw Error('Crop the photo before profiling')
  const data=fs.readFileSync(v.pixels)
  const result=profileFromPhoto({...spec,data})
  emit({url:spec.url,source:spec.source,...result,guideSha256:digest(controls),pixelSha256:digest(data)})
  return
 }
 if(v.pixels)throw Error('Use --pixels only with profile')
 if(['dusk','verify-dusk'].includes(cmd)){
  if(rest.length||v.landmark||v.place||v.focus||!!file!==(cmd==='dusk'))throw Error(usage)
  const {renderDusk,verifyDusk}=await import('./lib/dusk-output.mjs')
  emit(cmd==='dusk'?await renderDusk(cmd,file,v,version):verifyDusk(v))
  return
 }
 if(v.structures||v.look||v.background||v.land||v.extras||v.relief)throw Error('Use the dusk command with scene layers')
 if(['plan','fit'].includes(cmd)){
  if(rest.length||!file||v.focus||v.landmark||v.place)throw Error(usage)
  const source=fs.readFileSync(file)
  const data=JSON.parse(source)
  const report=cmd==='plan'?(await import('./lib/priority.mjs')).planPriority(data):(await import('./lib/photo-fit.mjs')).fitPhoto(data)
  emit({...report,inputSha256:digest(source)})
  if(v.strict&&cmd==='fit'&&report.status!=='passed')process.exitCode=2
  return
 }
 if(cmd==='verify'&&v.focus)throw Error('Verify reads the saved report. Do not pass --focus.')
 if(!['demo','build','verify'].includes(cmd)||rest.length||(cmd==='build')!==Boolean(file))throw Error(usage)
 const dir=path.resolve(v.out),out=n=>path.join(dir,n),names=['city.html','city.glb','report.json']
 const read=n=>fs.readFileSync(out(n))
 const summary=r=>({engine:r.engine,mode:r.mode,stats:r.stats,triangles:r.triangles,skipped:r.skipped,issues:r.issues.length,strictPass:!r.issues.length,review:'report.json',...(r.focus?{selected:r.focus.selectedCount,topShare:r.focus.topShare,extraTriangles:r.focus.detailTriangles,bakedSamples:r.focus.bakedSamples}:{})})
 const strict=r=>{if(v.strict&&r.issues.length)process.exitCode=2}
 if(cmd==='verify'){
  const manifest=JSON.parse(read('manifest.json'))
  for(const n of names)if(digest(read(n))!==manifest.sha256[n])throw Error('Stale or corrupt '+n)
  const r=JSON.parse(read('report.json')),b=read('city.glb')
  if(b.toString('ascii',0,4)!=='glTF'||b.readUInt32LE(4)!==2||b.readUInt32LE(8)!==b.length)throw Error('Invalid glTF container')
  const j=JSON.parse(b.toString('utf8',20,20+b.readUInt32LE(12)))
  const count=j.meshes.flatMap(m=>m.primitives).reduce((s,p)=>s+j.accessors[p.attributes.POSITION].count/3,0)
  if(count!==r.triangles||r.stats.buildings!==r.stats.known+r.stats.estimated+r.stats.unknown)throw Error('Count mismatch')
  emit({...summary(r),verified:true});strict(r);return
 }
 const assume=Number(v['assume-height'])
 if(!Number.isFinite(assume)||assume<0||assume>900)throw Error('Invalid fallback in metres')
 if(file&&fs.statSync(file).size>20*1024**2)throw Error('Crop input to 20 MiB')
 if(!!v.landmark!==!!v.place)throw Error('Use --landmark and --place together')
 let landmark=null
 if(v.landmark){
   const coords=v.place.split(',').map(x=>x.trim()?Number(x):NaN)
   if(coords.length!==3||!coords.every(Number.isFinite)||coords[2]<=0)throw Error('Use --place east,north,width in metres')
   if(fs.statSync(v.landmark).size>64*1024**2)throw Error('Landmark GLB exceeds 64 MiB')
   const bytes=fs.readFileSync(v.landmark)
   const {importGlb}=await import('./lib/landmark.mjs')
   landmark={coords,bytes,importGlb,sha256:digest(bytes)}
 }
 const raw=file?fs.readFileSync(file):Buffer.from(JSON.stringify(demo()))
 const options={example:cmd==='demo',assume,landmark}
 const brief=v.focus?fs.readFileSync(v.focus):null
 const {city,report}=brief?await (await import('./lib/workflow.mjs')).focusedModel(JSON.parse(raw),options,JSON.parse(brief)):model(JSON.parse(raw),options)
 if(brief)report.focus.inputSha256=digest(brief)
 report.engine='City Workbench '+version;report.inputSha256=digest(raw);report.assumeHeight=assume
 const outputs={'city.glb':glb(city),'city.html':html(city),'report.json':JSON.stringify(report,null,2)+'\n'}
 const manifest={engine:report.engine,sha256:Object.fromEntries(names.map(n=>[n,digest(outputs[n])]))}
 if(fs.existsSync(dir)){
  if(fs.lstatSync(dir).isSymbolicLink())throw Error('Choose an unlinked output directory')
  const list=fs.readdirSync(dir)
  if(list.length&&(!list.includes('manifest.json')||!JSON.parse(read('manifest.json')).engine?.startsWith('City Workbench ')))throw Error('Choose an empty output folder or a prior City Workbench build')
 }
 fs.mkdirSync(dir,{recursive:true})
 const stat=fs.statfsSync(dir)
 if(stat.bavail*stat.bsize<64*1024*1024+Object.values(outputs).reduce((s,b)=>s+Buffer.byteLength(b),0))throw Error('Insufficient free space')
 outputs['manifest.json']=JSON.stringify(manifest,null,2)+'\n'
 for(const [n,bytes] of Object.entries(outputs)){
   const tmp=out('.'+n+'.'+process.pid)
   fs.writeFileSync(tmp,bytes,{flag:'wx'});fs.renameSync(tmp,out(n))
 }
 emit({...summary(report),output:v.out});strict(report)
}
try{await main()}catch(error){console.error(JSON.stringify({error:error.message}));process.exitCode=1}
