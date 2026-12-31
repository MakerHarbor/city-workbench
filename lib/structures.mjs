// One geometric source for the portable PBR model, visibility pass and WebGL viewer.
import * as T from '../vendor/dusk-three.mjs'
import {packStatic,checkStatic} from './static-mesh.mjs'
const registry=new Map([['loft',()=>import('./loft.mjs')],['shell',()=>import('./shell.mjs')]])
export async function compileStructures(input,recipe,land,lod=0){
 if(![0,1,2].includes(lod))throw Error('Expected structure LOD 0, 1 or 2')
 if(input?.coordinates!=='local-m'||input.terrain)throw Error('Structure recipes need a flat local-m scene')
 if(!Array.isArray(recipe?.items)||!recipe.items.length)throw Error('Supply a nonempty items array for --structures')
 const features=new Map(),core=new Set()
 const put=(f,primary)=>{
  if(!f?.geometry||f.id===undefined)throw Error('Give every recipe feature a stable ID')
  const id=String(f.id)
  if(!id.trim()||primary&&core.has(id))throw Error('Expected unique footprint IDs')
  const old=features.get(id)
  if(old&&JSON.stringify(old.geometry.coordinates)!==JSON.stringify(f.geometry.coordinates))throw Error('Conflicting footprint for '+id)
  if(!old)features.set(id,f)
  if(primary)core.add(id)
 }
 for(const f of input.features)if(f.geometry?.type==='Polygon')put(f,true)
 for(const f of [...Object.values(land?.landmarks??{}),...(recipe.features??[])])put(f,false)
 const extras={format:1,meshes:[]},replace=[],details=[],claimed=new Set()
 for(const spec of recipe.items){
  if(spec?.detail!==undefined&&spec.detail!=='architectural')throw Error('Expected architectural detail or no detail override')
  const load=registry.get(spec?.kind)
  if(!load)throw Error('Unknown structure kind '+spec?.kind)
  if(!core.has(spec.id))throw Error('No matching primary building '+spec.id)
  const generator=(await load())[spec.kind]
  const {group,metrics,replace:ids,officeGrid}=generator(T,spec,features,lod)
  if(!ids?.includes(spec.id)||!Array.isArray(ids))throw Error('Missing replacement IDs')
  for(const id of ids){
   if(!features.has(id)||claimed.has(id))throw Error('Invalid or overlapping replacement '+id)
   claimed.add(id)
   if(core.has(id))replace.push(id)
  }
  const packed=packStatic(group)
  checkStatic(packed)
  const first=extras.meshes.length
  let count=0
  const low=[Infinity,Infinity,Infinity],high=low.map(v=>-v)
  for(const item of packed.meshes){
   const xyz=new Float32Array(Uint8Array.from(Buffer.from(item.positions,'base64')).buffer)
   for(let i=0;i<xyz.length;i++){
    const k=i%3
    low[k]=Math.min(low[k],xyz[i]);high[k]=Math.max(high[k],xyz[i])
   }
   count+=item.index?Buffer.from(item.index,'base64').length/12:xyz.length/9
   // Keep lighting aligned to the generator's real storey boundaries.
   // No city-specific heights or extra geometry in the exported GLB.
   if(spec.detail==='architectural'&&officeGrid&&/\/(vision-glass|spandrel)$/.test(item.name))
    item.officeGrid=officeGrid
   extras.meshes.push({...item,owner:spec.id,family:spec.kind,...(spec.detail?{detail:spec.detail}:{})})
  }
  if(count<=0||high.some((v,i)=>v-low[i]<.1))throw Error('Empty or flat structure '+spec.id)
  details.push({id:spec.id,kind:spec.kind,replace:ids.filter(id=>core.has(id)),
   first,...(spec.detail?{detail:spec.detail}:{}),meshes:packed.meshes.length,triangles:count,bounds:[low,high],metrics,
   sources:spec.sources??[],estimates:spec.estimates??[]})
 }
 return {extras,details,replace}
}

// Ordinary background ranking uses generated triangles for occlusion, even in
// the opening of a shell. No special model competes for the facade pool.
export function blockingMesh(extras,used){
 let id='@structures'
 while(used.has(id))id='@'+id
 const triangles=[]
 for(const m of extras.meshes){
  const p=new Float32Array(Uint8Array.from(Buffer.from(m.positions,'base64')).buffer)
  const index=m.index?new Uint32Array(Uint8Array.from(Buffer.from(m.index,'base64')).buffer):null
  const vectors=Array.from({length:p.length/3},(_,i)=>[p[3*i],p[3*i+1],p[3*i+2]])
  for(let i=0,n=index?.length??vectors.length;i<n;i+=3){
   triangles.push(index?[vectors[index[i]],vectors[index[i+1]],vectors[index[i+2]]]:[vectors[i],vectors[i+1],vectors[i+2]])
  }
 }
 return {id,triangles,occluderOnly:true}
}
