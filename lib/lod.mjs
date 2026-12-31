// Independent, deterministic landmark models from one metric recipe.
// No distance switch, post-export vertex deletion or screen-space impostors.
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {compileStructures} from './structures.mjs'
import {structureGlb} from './structure-glb.mjs'
import {lodViewer} from './lod-view.mjs'

const sha=b=>createHash('sha256').update(b).digest('hex')
const fingerprint=(file,b)=>({file,bytes:b.length,sha256:sha(b)})
const filename=i=>'lod'+i+'.glb'
const tiers=[0,1,2]

function compare(structures,prior,base){
 for(const [i,s] of structures.entries()){
  const a=base[i],v=prior?.[i]
  if(!a||a.id!==s.id||a.kind!==s.kind||v&&!(s.triangles<v.triangles))throw Error('LOD did not reduce '+s.id)
  const anchors=s.kind==='loft'?['height','center','anchors']:['opening','holes','span']
  for(const k of anchors){
   if(JSON.stringify(a.metrics[k])!==JSON.stringify(s.metrics[k]))throw Error('LOD changed '+s.id+' '+k)
  }
 }
}

export async function buildLods(input,recipe,{land,credit=''}={}){
 if(typeof credit!=='string'||credit.length>250)throw Error('Provide a short LOD credit string')
 const levels=[],models=[]
 for(const level of tiers){
  const model=await compileStructures(input,recipe,land,level)
  const binary=structureGlb(model.extras,credit),structures=model.details
  compare(structures,levels.at(-1)?.structures,levels[0]?.structures??structures)
  if(level&&binary.length>=levels.at(-1).bytes)throw Error('LOD file size did not decrease')
  const triangles=structures.reduce((n,o)=>n+o.triangles,0)
  levels.push({level,...fingerprint(filename(level),binary),meshes:model.extras.meshes.length,triangles,structures})
  models.push({...model,binary})
 }
 const inputs={district:sha(JSON.stringify(input)),recipe:sha(JSON.stringify(recipe))}
 if(land)inputs.land=sha(JSON.stringify(land))
 return {report:{format:1,units:'metres',axes:'east, up, south',credit,inputs,levels},models}
}

export async function exportLods(input,recipe,{land,out,credit=''}={}){
 const root=path.resolve(out)
 fs.mkdirSync(root,{recursive:true})
 if(fs.lstatSync(root).isSymbolicLink()||fs.readdirSync(root).length)throw Error('Choose a new or empty LOD output directory')
 const {report,models}=await buildLods(input,recipe,{land,credit})
 const buffers=models.map(m=>m.binary)
 const html=Buffer.from(lodViewer(buffers,credit))
 report.viewer=fingerprint('lod.html',html)
 const stat=fs.statfsSync(root)
 if(stat.bavail*stat.bsize<buffers.reduce((s,b)=>s+b.length,html.length)+64*1024**2)throw Error('Insufficient disk space for LOD files')
 const write=(name,b)=>fs.writeFileSync(path.join(root,name),b,{flag:'wx'})
 for(const i of tiers)write(filename(i),buffers[i])
 write('lod.html',html)
 write('lod.json',JSON.stringify(report,null,2)+'\n')
 return report
}

export function verifyLods(out){
 const read=(name,info)=>{
  const file=path.resolve(out,name)
  if(!fs.lstatSync(file).isFile())throw Error('Expected a regular LOD file')
  const b=fs.readFileSync(file)
  if(info&&(info.file!==name||b.length!==info.bytes||sha(b)!==info.sha256))throw Error('Changed LOD file '+name)
  return b
 }
 const report=JSON.parse(read('lod.json'))
 const {levels,viewer}=report
 if(report.format!==1||!Array.isArray(levels)||levels.length!==3||!viewer)throw Error('Invalid LOD report')
 for(const i of tiers){
  const entry=levels[i]
  if(entry?.level!==i||i&&!(entry.bytes<levels[i-1].bytes))throw Error('Invalid LOD order')
  const b=read(filename(i),entry),end=20+b.readUInt32LE(12)
  if(b.toString('ascii',0,4)!=='glTF'||b.readUInt32LE(4)!==2||b.readUInt32LE(8)!==b.length||
     b.toString('ascii',16,20)!=='JSON'||end+8+b.readUInt32LE(end)!==b.length||b.readUInt32LE(end+4)!==0x004e4942)
    throw Error('Invalid GLB layout')
  const doc=JSON.parse(b.toString('utf8',20,end))
  const owners=doc.scenes[doc.scene].nodes.map(n=>doc.nodes[n])
  if(doc.meshes.length!==entry.meshes||owners.length!==entry.structures.length||
     (doc.asset.copyright??'')!==report.credit)throw Error('LOD metadata differs')
  let triangles=0
  for(const [j,owner] of owners.entries()){
   const s=entry.structures[j]
   let subtotal=0
   for(const k of owner.children){
    const primitives=doc.meshes[doc.nodes[k].mesh].primitives
    for(const p of primitives){
     const count=doc.accessors[p.indices].count
     if(p.mode!==4||!Number.isInteger(count)||count<3||count%3)throw Error('Invalid indexed LOD')
     subtotal+=count/3
    }
   }
   if(s.id!==owner.name||s.meshes!==owner.children.length||s.triangles!==subtotal)throw Error('LOD structure differs')
   triangles+=subtotal
  }
  if(triangles!==entry.triangles)throw Error('Unexpected LOD triangle count')
  compare(entry.structures,levels[i-1]?.structures,levels[0].structures)
 }
 read('lod.html',viewer)
 return {...report,verified:true}
}
