import {model} from './scene.mjs'
import {planPriority} from './priority.mjs'

// Default survey: three orthographic views of the whole block. Inputs to
// planPriority may replace them with any real perspective shot matrices.
export function survey(objects,width,height){
 const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity]
 for(const o of objects)for(const face of o.triangles)for(const v of face)
  for(let k=0;k<3;k++){min[k]=Math.min(min[k],v[k]);max[k]=Math.max(max[k],v[k])}
 const mid=min.map((n,i)=>(n+max[i])*.5)
 const r=Math.max(1,Math.hypot(...max.map((n,i)=>n-min[i]))*.51)
 return [-.73,.98,3.54].map((az,i)=>{
  const a=Math.cos(az),b=Math.sin(az),c=Math.cos(.57),d=Math.sin(.57)
  const rows=[[a,0,-b],[-b*d,c,-a*d],[-b*c,-d,-a*c]]
  const matrix=new Array(16).fill(0)
  for(const [axis,row]of rows.entries()){
   const scale=Math.min(1,axis===0?height/width:axis===1?width/height:1)/r
   for(let k=0;k<3;k++){
    matrix[axis+4*k]=row[k]*scale
    matrix[axis+12]-=mid[k]*row[k]*scale
   }
  }
  matrix[15]=1
  return {id:'survey-'+(i+1),matrix}
 })
}

function boundsFor(objects){
 return objects.filter(o=>!o.occluderOnly).map(o=>{
  let x=Infinity,z=x,X=-x,Z=-x,y=x,Y=-x
  for(const f of o.triangles)for(const [a,b,c] of f){
   x=Math.min(x,a); X=Math.max(X,a); y=Math.min(y,b)
   Y=Math.max(Y,b); z=Math.min(z,c); Z=Math.max(Z,c)
  }
  return {id:o.id,x,z,X,Z,y,Y}
 })
}

// Deterministic hemispherical samples per selected building, baked into
// building vertex colours for the HTML and GLB. Neighbour boxes are a cheap
// proxy for sky obstruction. This pass never touches source heights.
function bake(city,objects,selected){
 const list=boundsFor(objects),mesh=city.meshes.buildings
 for(const b of list){
  const row=selected.get(b.id)
  if(!row)continue
  const {start,end}=row.surface
  delete row.surface
  const n=row.renderBudget
  row.bakedSamples=0
  if(!n||b.Y-b.y<.1)continue
  const x=(b.x+b.X)/2,y=b.y+(b.Y-b.y)*.42,z=(b.z+b.Z)/2
  const near=list.filter(o=>o!==b&&o.Y>y&&o.X>x-250&&o.x<x+250&&o.Z>z-250&&o.z<z+250)
  let blocked=0
  for(let i=0;i<n;i++){
   const ang=(i+.5)*2.39996323,s=(i+.5)/n,d=Math.sqrt(1-s*s)
   const dx=Math.cos(ang)*d||1e-9,dz=Math.sin(ang)*d||1e-9
   for(const o of near){
    const u=(o.x-x)/dx,v=(o.X-x)/dx,j=(o.z-z)/dz,k=(o.Z-z)/dz
    const t=Math.max(0,Math.min(u,v),Math.min(j,k),(o.y-y)/s)
    if(t<Math.min(250,Math.max(u,v),Math.max(j,k),(o.Y-y)/s)){blocked++;break}
   }
  }
  row.bakedSamples=n
  row.skyFraction=1-blocked/n
  for(let j=start;j<end;j+=3){
   const altitude=(mesh.positions[j+1]-b.y)/(b.Y-b.y)
   const k=1-.37*(blocked/n)*(1-altitude)
   for(let ch=0;ch<3;ch++)mesh.colors[j+ch]*=k
  }
 }
}

export function planScene(objects,brief={}){
 if(!brief||Array.isArray(brief)||typeof brief!=='object')throw Error('Expected focus options')
 const {width=320,height=180,top=20,modelBudget=8000,renderBudget=400}=brief
 const views=brief.views??survey(objects,width,height)
 return planPriority({objects,views,width,height,top,modelBudget,renderBudget})
}

function contains(obj,x,north){
 const cross=(a,b)=>(a[0]-x)*(b[2]+north)-(a[2]+north)*(b[0]-x)
 return obj.triangles.some(([a,b,c])=>{
  const u=cross(a,b),v=cross(b,c),w=cross(c,a)
  return Math.abs(u+v+w)>1e-8&&(Math.min(u,v,w)>=-1e-7||Math.max(u,v,w)<=1e-7)
 })
}

export async function focusedModel(input,opts,brief){
 let roof=null
 const proxy=(photoHeights=null)=>{
  const objects=[]
  const {report}=model(input,{...opts,collect:objects,photoHeights,roof})
  const plan=planScene(objects,brief)
  return {objects,report,plan}
 }
 if(!brief||typeof brief!=='object'||Array.isArray(brief))throw Error('Use a JSON object for --focus')
 if(brief.renderBudget>100000)throw Error('Use at most 100000 baked samples per district')
 if(brief.applyPhoto===true&&!brief.photo)throw Error('applyPhoto requires photo evidence')
 let pass=proxy()
 const first=pass.plan.ranking.filter(r=>r.selected).map(r=>r.id)
 const photoHeights=new Map()
 let evidence=null
 if(brief.photo){
  const {fitPhoto}=await import('./photo-fit.mjs')
  evidence=fitPhoto(brief.photo)
  const byId=new Map(pass.report.objects.map(o=>[o.id,o]))
  const bounds=new Map(boundsFor(pass.objects).map(b=>[b.id,b]))
  if(brief.applyPhoto===true){
   if(input.coordinates!=='local-m'||input.terrain)throw Error('Photo updates need a flat local-m scene')
   if(evidence.status==='passed'){
    for(const hit of evidence.targets){
     const h=hit.suggestedHeight, old=byId.get(hit.id)
     if(!first.includes(hit.id)||!old||!['unknown','assumed'].includes(old.source)||!(h>0&&h<=900))continue
     const b=bounds.get(hit.id)
     const [x,north,z]=brief.photo.targets.find(o=>o.id===hit.id).point
     if(x<b.x-.1||x>b.X+.1||-north<b.z-.1||-north>b.Z+.1||Math.abs(z-(old.height??0))>.1)continue
     if(contains(pass.objects.find(o=>o.id===hit.id),x,north))photoHeights.set(hit.id,h)
    }
   }
  }
  if(brief.applyPhoto===true && evidence.status==='passed' && evidence.roof?.status==='passed'){
   const key=evidence.roof.id, ref=byId.get(key)
   const index=input.features.findIndex((f,i)=>String(f.id??f.properties?.id??'row-'+i)===key)
   const fp=input.features[index]?.geometry.coordinates?.[0]?.slice(0,-1)
   const source=brief.photo.roof.ring
   const ring=source[0][0]===source.at(-1)[0]&&source[0][1]===source.at(-1)[1]?source.slice(0,-1):source
   if(first.includes(key)&&!photoHeights.has(key)&&ref?.source==='field'&&ref.height&&Math.abs(ref.height-evidence.roof.top)<.01&&fp?.length===ring.length&&
      fp.every((p,i)=>Math.hypot(p[0]-ring[i][0],p[1]-ring[i][1])<.05))roof=evidence.roof
  }
  if(photoHeights.size||roof)pass=proxy(photoHeights)
 }
 const selected=new Map(pass.plan.ranking.filter(r=>r.selected).map(r=>[r.id,r]))
 for(const row of selected.values()){
  if(roof?.id===row.id)row.review='single-view-roof'
  else if(photoHeights.has(row.id))row.review='photo-estimate'
  else if(brief.photo?.targets?.some(o=>o.id===row.id))row.review='inspect-photo-report'
 }
 const result=model(input,{...opts,focus:selected,photoHeights,roof})
 if(brief.applyPhoto===true){
  if(evidence.status!=='passed')result.report.issues.push({id:'@photo',reason:'photo-fit-needs-review'})
  if(brief.photo.roof&&!roof)result.report.issues.push({id:brief.photo.roof.id,reason:'photo-roof-not-applied'})
  for(const t of brief.photo.targets??[])if(t.source==='placeholder'&&!photoHeights.has(t.id)){
   result.report.issues.push({id:t.id,reason:'photo-height-not-applied'})
  }
 }
 bake(result.city,pass.objects,selected)
 const rows=[...selected.values()]
 result.report.focus={...pass.plan,initialSelection:first,roofUpdate:roof?.id??null,photo:evidence,photoUpdates:Object.fromEntries(photoHeights),
  detailTriangles:rows.reduce((s,r)=>s+r.detailTriangles,0),bakedSamples:rows.reduce((s,r)=>s+r.bakedSamples,0)}
 return result
}
