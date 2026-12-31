// Metric scene compiler. Keep the small district GLB pipeline independent.
import * as T from '../vendor/dusk-three.mjs'
import {checkStatic} from './static-mesh.mjs'
import {planPriority} from './priority.mjs'
const yes=x=>['true','yes','1'].includes(String(x))
// A bridge tag may name the structure instead of containing a boolean.
const bridge=value=>yes(value)||['viaduct','covered','movable','cantilever','trestle','aqueduct','boardwalk'].includes(String(value).toLowerCase())
const finite=Number.isFinite
const point=p=>Array.isArray(p)&&p.length>=2&&p.slice(0,2).every(n=>finite(n)&&Math.abs(n)<1e5)
const same=(a,b)=>a[0]===b[0]&&a[1]===b[1]
const length=v=>{
 const m=String(v).trim().match(/^(\d+(?:\.\d+)?)\s*(m|ft|')?$/i)
 return m?Number(m[1])*(m[2]&&m[2].toLowerCase()!=='m'?.3048:1):0
}
const path=(s,project)=>Array.isArray(s)&&s.length>=2&&s.length<=20000&&s.every(point)?s.map(project).filter((p,i,x)=>!i||!same(p,x[i-1])):[]
const area=(a,b,c)=>Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))*.5
function polygon(geometry,project){
 const paths=geometry.coordinates.map(r=>path(r,project))
 if(!paths.length||paths.some(r=>r.length<4||!same(r[0],r.at(-1))))return
 const rings=paths.map(r=>r.slice(0,-1)),p=rings.flat(),vectors=rings.map(r=>r.map(q=>new T.Vector2(...q)))
 const [outer,...holes]=vectors
 const a=Math.abs(T.ShapeUtils.area(outer))-holes.reduce((s,r)=>s+Math.abs(T.ShapeUtils.area(r)),0)
 if(a<.2)return
 const faces=T.ShapeUtils.triangulateShape(outer,holes)
 const measure=faces.reduce((s,f)=>s+area(...f.map(i=>p[i])),0)
 if(!faces.length||Math.abs(a-measure)>Math.max(.002,a*1e-6))return
 return {p,faces,rings}
}
function xyz(p){return Array.isArray(p)&&p.length===3&&p.every(v=>finite(v)&&Math.abs(v)<1e5)}
function cams(list){
 if(!Array.isArray(list)||!list.length||list.length>80)throw Error('Provide 1 to 80 cameras')
 return list.map(({eye,target,fov=40,name,weight=1},i)=>{
  if(!xyz(eye)||!xyz(target)||eye[1]<=0||!finite(fov)||fov<4||fov>108||Math.hypot(...target.map((x,j)=>x-eye[j]))<4||Math.hypot(...target.map((x,j)=>x-eye[j]))>11000)throw Error('Invalid camera '+i)
  return {eye,target,fov,name:String(name||'View '+(i+1)).slice(0,55),weight}
 })
}
export function cameraMatrices(cameras,aspect){
 return cameras.map(({eye,target,fov,weight},i)=>{
  const c=new T.PerspectiveCamera(fov,aspect,.7,32000)
  c.position.set(...eye);c.lookAt(...target);c.updateMatrixWorld()
  return {id:'shot-'+(i+1),matrix:new T.Matrix4().multiplyMatrices(c.projectionMatrix,c.matrixWorldInverse).toArray(),weight}
 })
}
function shell([h,p,faces,id,tags,lens],occluderOnly){
 const cap=p.map(([x,y])=>[x,h,-y]),base=p.map(([x,y])=>[x,tags.min_height,-y])
 const triangles=faces.map(f=>f.map(i=>cap[i]))
 let off=0
 for(const n of lens){
  for(let i=0;i<n;i++){
   const j=off+(i+1)%n,k=off+i
   triangles.push([cap[k],base[k],base[j]],[base[j],cap[j],cap[k]])
  }
  off+=n
 }
 return {id,triangles,occluderOnly}
}
export function stageDusk(input,{look={},land,background,extras,relief,blocker,assume=0}={}){
 if(!look||typeof look!=='object'||Array.isArray(look))throw Error('Expected a look object')
 for(const layer of [land,background]){
  if(!layer)continue
  if(!Array.isArray(layer.features)||layer.coordinates!=='local-m')throw Error('Use local-m district layers')
  if(input?.origin&&layer.origin&&Math.hypot(input.origin[0]-layer.origin[0],input.origin[1]-layer.origin[1])>1e-7)throw Error('Mismatched local layer origins')
 }
 if(!input?.features?.length||input.type!=='FeatureCollection'||input.terrain)throw Error('Dusk expects flat GeoJSON. Use build for a sloped site.')
 if(relief){
  const {cols,rows,heights,scale,ox,oy}=relief
  if(![cols,rows].every(n=>Number.isInteger(n)&&n>1&&n<=4096)||![scale,ox,oy].every(finite)||scale<=0||cols*rows!==heights?.length||!heights.every(finite))throw Error('Invalid relief')
 }
 if(!finite(assume)||assume<0||assume>900)throw Error('Invalid assumed height')
 const local=input.coordinates==='local-m'
 if(!local&&(land||background||relief||extras))throw Error('Use local-m when combining layers')
 const pts=local?[]:input.features.flatMap(f=>f.geometry?.type==='Polygon'?f.geometry.coordinates[0]:f.geometry?.type==='LineString'?f.geometry.coordinates:[])
 if(pts.some(p=>!point(p)||Math.abs(p[0])>180||Math.abs(p[1])>85))throw Error('Check coordinates')
 const ext=r=>r.reduce(([l,b,u,v],[x,y])=>[Math.min(l,x),Math.min(b,y),Math.max(u,x),Math.max(v,y)],[Infinity,Infinity,-Infinity,-Infinity])
 const [x0,y0,x1,y1]=local?[0,0,0,0]:ext(pts)
 const origin=[(x0+x1)/2,(y0+y1)/2]
 const project=([x,y])=>local?[x,y]:[(x-origin[0])*111195.08*Math.cos(origin[1]*Math.PI/180),(y-origin[1])*111195.08]
 const context=[],horizon=[],roads=[],parks=[],water=[],coast=[],issues=[],ids=new Set(),sources=[],excludeIndices=[],filtered=[]
 const omit=new Set(look.replace??[])
 if(omit.size&&!extras)throw Error('Replacement IDs require a supplied landmark layer')
 if(extras)checkStatic(extras)
 const reject=(id,reason)=>issues.push({id,reason})
 const roadsizes={motorway:14,trunk:13,primary:12,secondary:10,tertiary:9,service:4.5,footway:2.4,cycleway:2.6,path:2.1}
 function road(g,t,id,isBridge=false){
  const q=path(g.coordinates,project)
  if(q.length<2)return reject(id,'invalid-road')
  const w=length(t.width)||length(t.estimatedWidth)||roadsizes[t.highway]||6
  if(!finite(w)||w<=0||w>100)return reject(id,'invalid-width')
  roads.push([w,q,isBridge?Math.min(20,5*Math.max(1,Number(t.layer)||1)):0])
 }
 function ingest(collection,far){
  for(const [i,f] of collection.features.entries()){
   const t=f.properties||{},g=f.geometry,id=String(f.id??t.id??(far?'far-':'row-')+i)
   if(!id.trim()||ids.has(id)){reject(id,'duplicate-or-empty-id');continue}
   ids.add(id)
   if(t.location==='underground'||yes(t.tunnel)||t.building==='underground'){reject(id,'underground');continue}
   if(g?.type==='LineString'&&(t.highway||t.kind==='road')&&!far){road(g,t,id,bridge(t.bridge));continue}
   if(g?.type!=='Polygon'||t.building==='no'||!(t.building||t['building:part']||t.height||t['building:levels']||t.kind==='building')){reject(id,'unsupported-feature');continue}
   if(t['building:part']==='roof'&&Number(t['building:min_level'])>=Number(t['building:levels'])){
    filtered.push({id,reason:'roof-with-inconsistent-levels'});continue
   }
   const poly=polygon(g,project)
   if(!poly){reject(id,'invalid-footprint');continue}
   const {p,faces,rings}=poly
   const h=length(t.height),lv=Number(t['building:levels']),floor=Number.isInteger(lv)&&lv>0?lv*3.2:0
   const height=h||floor||assume
   if(!height||height>900){reject(id,height?'height-range':'unknown-height');continue}
   const lower=t.min_height==null&&Number(t['building:min_level'])>0?height*Number(t['building:min_level'])/(lv||Math.max(1,Math.round(height/3.2))):length(t.min_height)
   if(!finite(lower)||lower>=height){reject(id,'invalid-min-height');continue}
   const tags={min_height:lower}
   for(const k of ['building','height','building:levels','building:colour','building:material','building:min_level','roof:shape','style','name','office'])if(t[k]!=null)tags[k]=String(t[k]).slice(0,100)
   if(!far&&omit.has(id))excludeIndices.push(context.length)
   const source=h?'field':floor?'levels':'assumed'
   sources.push({id,source,height,far})
   ;(far?horizon:context).push([height,p,faces,id,tags,rings.map(r=>r.length)])
  }
 }
 ingest(input,false)
 if(background)ingest(background,true)
 if(!context.length)throw Error('No valid buildings with heights. Supply heights, levels or --assume-height in metres.')
 if(excludeIndices.length!==omit.size)throw Error('A replacement ID does not match a core building. Recheck '+[...omit].filter(id=>!context.some(o=>o[3]===id)).join(','))
 if(land)for(const f of land.broadSea?[...land.features.filter(f=>f.properties.kind!=='sea'),land.bay??land.broadSea]:land.features){
  const t=f.properties??{},g=f.geometry,k=t.kind
  if(g?.type==='LineString'){
   if(k==='bridge'||k==='path'||k==='road')road(g,t,f.id,k==='bridge')
   if(k==='coastline'){const q=path(g.coordinates,project);if(q.length>=2)coast.push(q)}
  }else if(g?.type==='Polygon'&&['park','forest','water','sea','sports','grass','wetland'].includes(k)){
   const a=polygon(g,project)
   if(!a){reject(String(f.id),'invalid-land-ring');continue}
   if(k==='water'||k==='sea')water.push([a.p,a.faces,k])
   else parks.push([a.p,a.faces,a.rings,k])
  }
 }
 const [l,b,r,u]=ext(context.flatMap(o=>o[1])),span=Math.max(45,r-l,u-b)
 if(span>10000)throw Error('Crop the core district to at most 10 km')
 const tallest=context.reduce((a,o)=>o[0]>a[0]?o:a),[a,c,d,e]=ext(tallest[1])
 const x=(a+d)*.5,z=-(c+e)*.5,h=tallest[0]
 const dist=Math.max(h*1.85,span*.34,55)
 const cameras=cams(look.cameras??[
  {name:'Skyline',eye:[x+dist*.81,h*.53+dist*.19,z+dist*.57],target:[x,h*.42,z],fov:42},
  {name:'District',eye:[x-span*.32,h+span*.53,z+span*.74],target:[(l+r)/2,h*.23,-(u+b)/2],fov:49},
  {name:'Facade',eye:[x+Math.max(1.23*h,d-a),h*.13+4,z-Math.max(h,.9*(e-c))],target:[x,h*.5,z],fov:45}])
 const width=look.width??320,height=look.height??180
 const views=cameraMatrices(cameras,width/height)
 const objects=context.flatMap((o,i)=>blocker&&excludeIndices.includes(i)?[]:[shell(o,excludeIndices.includes(i))])
 if(blocker)objects.push(blocker)
 for(const o of horizon)objects.push(shell(o,true))
 const plan=planPriority({objects,views,width,height,top:look.top??20,modelBudget:look.modelBudget??120000,renderBudget:look.renderBudget??192})
 const idx=new Map(context.map((o,i)=>[o[3],i]))
 const priority=plan.ranking.filter(r=>r.selected).map(r=>({...r,index:idx.get(r.id),tags:context[idx.get(r.id)][4]}))
 const az=look.sunAzimuth??274
 if(!finite(az))throw Error('Invalid sunAzimuth')
 const light=az*Math.PI/180
 const optics=look.optics
 if(optics!=null){
  if(typeof optics!=='object'||Array.isArray(optics))throw Error('Invalid optical parameters')
  for(const [key,value] of Object.entries(optics)){
   if(key==='atmosphere'&&typeof value==='boolean')continue
   const limits={elevation:[1,60],exposure:[-2,2],contact:[0,1],bloom:[0,.5],temperature:[-.4,.4]}[key]
   if(!Array.isArray(limits)||!finite(value)||value<limits[0]||value>limits[1])throw Error('Invalid optical parameter '+key)
  }
 }
 const counts=far=>Object.fromEntries(['field','levels','assumed'].map(s=>[s,sources.filter(o=>o.far===far&&o.source===s).length]))
 const credit=String(look.credit||'').slice(0,250)
 const stage={context,horizon,roads,parks,water,coast,priority,excludeIndices,cameras,extras,relief,credit,
   probe:look.probe??[x,z,Math.max(20,h)],sun:[Math.sin(light),optics?.elevation?Math.tan(optics.elevation*Math.PI/180):.065,-Math.cos(light)],span,...(optics?{optics}:{})}
 if(!xyz(stage.probe)||stage.probe[2]<=0)throw Error('Invalid probe centre or height')
 const report={counts:{core:counts(false),far:counts(true),roads:roads.length,water:water.length,parks:parks.length},origin:local?land?.origin??null:origin,
  assumedHeight:assume,issues,filtered,sources,credit,creditUrl:look.creditUrl,cameras,lighting:stage.sun,...(optics?{optics}:{}),replace:[...omit],plan:{...plan,ranking:priority},staticMeshes:extras?.meshes.length??0}
 return {stage,report}
}
