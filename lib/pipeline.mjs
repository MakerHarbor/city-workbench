// Assemble a reviewable district and its level-of-detail assets from one input.
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {performance} from 'node:perf_hooks'
import {isDeepStrictEqual} from 'node:util'
import {checkSpatial} from './spatial.mjs'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const save=(p,v)=>fs.writeFileSync(p,JSON.stringify(v,null,2)+'\n',{flag:'wx'})
const load=p=>{
 if(!fs.statSync(p).isFile()||fs.statSync(p).size>70*1024**2)throw Error('Expected local JSON file up to 70 MiB')
 const bytes=fs.readFileSync(p)
 return {data:JSON.parse(bytes),hash:sha(bytes)}
}
const lodFlags=['out','structures','land','lod-id','strict']
const flags={
 spatial:['strict','clearance'],lod:[...lodFlags,'credit'],'verify-lod':['out','strict'],
 pipeline:[...lodFlags,'look','relief','background','assume-height','clearance'],
 'verify-pipeline':['out','strict']
}
const simple=list=>list.map(({level,file,triangles,meshes,bytes,sha256})=>({level,file,triangles,meshes,bytes,sha256}))
const control=['spatial.json','district/dusk-manifest.json','lod/lod.json']
function metres(value,flag,limit){
 if(value===undefined)return 0
 const number=Number(value)
 if(!String(value).trim()||!Number.isFinite(number)||number<0||number>limit)
  throw Error('--'+flag+' must be between 0 and '+limit+' metres')
 return number
}
function checksums(root){
 return Object.fromEntries(control.map(name=>[name,sha(fs.readFileSync(path.join(root,name)))]))
}
function checkSelection(dusk,lod){
 for(const entry of lod.levels[0].structures){
  const ref=dusk.structures.find(m=>m.id===entry.id)
  if(!ref||ref.triangles!==entry.triangles||entry.kind!==ref.kind)
   throw Error('Landmark differs from the district: '+entry.id)
 }
}
async function verify(root){
 const {verifyLods}=await import('./lod.mjs')
 const {verifyDusk}=await import('./dusk-output.mjs')
 const report=load(path.join(root,'run.json')).data
 const current=checksums(root)
 for(const key of control)if(current[key]!==report.files[key])throw Error('Changed report '+key)
 const scene=verifyDusk({out:path.join(root,'district')})
 const lod=verifyLods(path.join(root,'lod'))
 const spatial=load(path.join(root,'spatial.json')).data
 const dusk=load(path.join(root,'district/dusk.json')).data
 checkSelection(dusk,lod)
 if(dusk.inputs.geojson!==spatial.inputSha256||report.inputSha256!==spatial.inputSha256||
    report.engine!==spatial.engine||scene.engine!==report.engine+' dusk'||
    !isDeepStrictEqual(report.district,scene)||
    !isDeepStrictEqual(report.selectedIDs,lod.levels[0].structures.map(x=>x.id))||
    !isDeepStrictEqual(report.levels,simple(lod.levels))||
    !isDeepStrictEqual(report.spatial,spatial.summary)||
    report.strictPass!==(scene.strictPass&&spatial.strictPass))throw Error('Mismatched run reports')
 return {...report,verified:true}
}

export async function run(cmd,file,v,version){
 for(const key of Object.keys(v))if(!flags[cmd].includes(key))throw Error('Unexpected --'+key+' for '+cmd)
 const checking=cmd.startsWith('verify-')
 if(checking?file!==undefined:!file)throw Error(checking?'Verification reads --out only':'Provide district.geojson')
 const isLod=cmd.endsWith('lod'),out=path.resolve(v.out??(isLod?'dist-lod':'dist-pipeline'))
 const engine='City Workbench '+version
 // Reject invalid scalar options before creating a directory or writing spatial.json.
 const clearance=metres(v.clearance,'clearance',100)
 const assumption=metres(v['assume-height'],'assume-height',900)
 if(v['lod-id']!==undefined&&!String(v['lod-id']).trim())throw Error('Provide a nonempty --lod-id')
 if(cmd==='verify-pipeline')return verify(out)
 if(cmd==='verify-lod')return {engine,...(await import('./lod.mjs')).verifyLods(out)}
 const start=performance.now(),stages=[]
 const step=async(name,fn)=>{
  const t=performance.now(),result=await fn()
  stages.push({name,ms:+(performance.now()-t).toFixed(2)})
  return result
 }
 const {data:input,hash:inputSha256}=load(file)
 const inspect=()=>({engine,inputSha256,...checkSpatial(input,{clearance})})
 if(cmd==='spatial')return inspect()
 if(!v.structures)throw Error('Provide --structures recipe.json')
 const {exportLods,verifyLods}=await import('./lod.mjs')
 const recipeFile=load(v.structures),recipe=recipeFile.data
 const land=v.land?load(v.land):null
 if(v['lod-id']!==undefined){
  recipe.items=recipe.items.filter(s=>s.id===v['lod-id'])
  if(recipe.items.length!==1)throw Error('Select exactly one recipe ID')
 }
 if(cmd==='lod')return {engine,...await exportLods(input,recipe,{out,land:land?.data,credit:v.credit})}
 const look=v.look?load(v.look):null
 fs.mkdirSync(out,{recursive:true})
 if(fs.lstatSync(out).isSymbolicLink()||fs.readdirSync(out).length)throw Error('Choose a fresh pipeline directory')
 const spatial=await step('spatial',inspect)
 save(path.join(out,'spatial.json'),spatial)
 const {renderDusk,verifyDusk}=await import('./dusk-output.mjs')
 const sceneFlags={...v,out:path.join(out,'district'),strict:false,'assume-height':String(assumption)}
 await step('district',()=>renderDusk('dusk',file,sceneFlags,version))
 const district=verifyDusk(sceneFlags)
 const meta=load(path.join(sceneFlags.out,'dusk.json')).data
 if(meta.inputs.geojson!==inputSha256||meta.inputs.structures!==recipeFile.hash||
    meta.inputs.land!==land?.hash||meta.inputs.look!==look?.hash)throw Error('Input changed during the build')
 const dir=path.join(out,'lod')
 await step('lod',()=>exportLods(input,recipe,{land:land?.data,out:dir,credit:look?.data?.credit??''}))
 const lod=await step('verify-lod',()=>verifyLods(dir))
 checkSelection(meta,lod)
 if(!v['lod-id']&&lod.levels[0].sha256!==sha(fs.readFileSync(path.join(sceneFlags.out,'landmarks.glb'))))
  throw Error('LOD0 does not match the district model')
 const report={engine,inputSha256,spatial:spatial.summary,district,levels:simple(lod.levels),
  selectedIDs:lod.levels[0].structures.map(x=>x.id),strictPass:spatial.strictPass&&district.strictPass,
  stages,elapsedMs:+(performance.now()-start).toFixed(2),files:checksums(out)}
 save(path.join(out,'run.json'),report)
 return report
}
