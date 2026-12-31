/**
 * Dusk building renderer. Coordinates in the input are [east, north] metres.
 * The generated geometry is in world [east, elevation, -north] metres.
 * Shells are always retained. A focus allocation caps additional triangles,
 * independently from the per-facade-pixel height-field sample allowance.
 * Inferred bays, roofs and lighting are visualization aids, never measurements.
 */
import {ShapeUtils,Vector2} from '../vendor/polygon.mjs'
import {facadeVertex,facadeFragment} from './district-facade.mjs'
import {backgroundVertex,backgroundFragment,facadePlan,families,coatings,panels} from './background.mjs'
import {streetDetail} from './street-detail.mjs'

function variation(key){
 let n=2166136261
 for(const c of String(key))n=Math.imul(n^c.charCodeAt(0),16777619)
 n=Math.imul(n^(n>>>15),0x1b873593)
 return (n>>>0)/4294967296
}
function styleFor(tags,H,seed,edges){
 const use=tags.building, material=tags['building:material']
 if(tags.shop==='mall'||use==='retail')return 1
 if(tags.amenity==='exhibition_centre'||['hangar','industrial','warehouse'].includes(use))return 2
 if(use==='hotel'||tags.tourism==='hotel')return 7
 if(['residential','house','apartments','dormitory'].includes(use))return H>20?11:3
 if(['brick','stone','concrete','plaster'].includes(material))return 3
 if(['blue','cyan','#0372a6'].includes(tags['building:colour']))return 8
 if(['black','darkgrey','darkgray'].includes(tags['building:colour']))return 9
 if(edges.length>13&&H>60&&edges.filter(e=>e.w<10).length>10)return 5
 if(material==='mirror')return 10
 if(material==='glass')return seed>.62?6:5
 if(H<25&&!['commercial','office'].includes(use))return 3
 if(H<72)return seed<.45?11:4
 return [4,5,6,8,9,10][Math.floor(seed*6)]
}
function border(poly,hole=false){
 let area=0
 const edges=poly.map(([x,z],i)=>{
  const [X,Z]=poly[(i+1)%poly.length],w=Math.hypot(X-x,Z-z)
  area+=x*Z-z*X
  return {x,z,w,u:(X-x)/w,v:(Z-z)/w}
 }).filter(e=>e.w>.005)
 const sign=Math.sign(area)*(hole?-1:1)
 for(const e of edges){e.nx=e.v*sign;e.nz=-e.u*sign;e.hole=hole}
 return edges
}
function facesFor(src,p,rings){
 if(!src?.length){
  const points=[],map=[]
  let offset=0
  for(const ring of rings){
   const closed=ring[0][0]===ring.at(-1)[0]&&ring[0][1]===ring.at(-1)[1]
   const open=closed?ring.slice(0,-1):ring
   points.push(open.map(a=>new Vector2(...a)))
   open.forEach((_,i)=>map.push(offset+i))
   offset+=ring.length
  }
  return ShapeUtils.triangulateShape(points[0],points.slice(1)).map(t=>t.map(i=>map[i]))
 }
 const f=Array.isArray(src[0])?src:Array.from({length:Math.floor(src.length/3)},(_,i)=>[src[i*3],src[i*3+1],src[i*3+2]])
 return f.filter(t=>t.length===3&&t.every(i=>Number.isInteger(i)&&i>=0&&i<p.length))
}
function fieldBuilder(T){
 const n=2048,data=new Uint8Array(n*n)
 const texture=new T.DataTexture(data,n,n,T.RedFormat,T.UnsignedByteType)
 texture.name='District heights'
 texture.magFilter=texture.minFilter=T.LinearFilter
 texture.needsUpdate=true
 function paint(rings,top){
  const code=Math.min(255,Math.max(0,Math.round(top*255/640)))
  const outlines=rings.map(poly=>poly.map(([x,z])=>[x*.5+n*.5,z*.5+n*.5]))
  let min=n,max=0
  for(const [,z] of outlines[0]){min=Math.min(min,z);max=Math.max(max,z)}
  const lo=Math.max(0,Math.ceil(min-.5)),hi=Math.min(n-1,Math.floor(max-.5))
  for(let z=lo;z<=hi;z++){
   const line=z+.5,cuts=[]
   for(const q of outlines)for(let i=0,j=q.length-1;i<q.length;j=i++){
    const [a,b]=q[j],[c,d]=q[i]
    if((b>line)!==(d>line))cuts.push(a+(c-a)*(line-b)/(d-b))
   }
   cuts.sort((a,b)=>a-b)
   for(let k=0;k+1<cuts.length;k+=2){
    const end=Math.min(n,Math.ceil(cuts[k+1]-.5))
    for(let x=Math.max(0,Math.ceil(cuts[k]-.5));x<end;x++){
     const i=z*n+x
     if(data[i]<code)data[i]=code
    }
   }
  }
 }
 return {paint,texture}
}

// A small inscribed disk keeps plant within concave roofs, away from parapets.
function inset(edges){
 let x0=Infinity,x1=-Infinity,z0=Infinity,z1=-Infinity
 for(const {x,z} of edges){x0=Math.min(x,x0);x1=Math.max(x,x1);z0=Math.min(z,z0);z1=Math.max(z,z1)}
 let site,best=9
 for(let i=1;i<6;i++)for(let j=1;j<6;j++){
  const x=x0+i*(x1-x0)/6,z=z0+j*(z1-z0)/6
  let inside=false,min=Infinity
  for(const {x:a,z:b,u,v,w} of edges){
   if((b>z)!==(b+v*w>z)&&x<a+(z-b)*u/v)inside=!inside
   const l=Math.max(0,Math.min(w,(x-a)*u+(z-b)*v))
   min=Math.min(min,(x-a-l*u)**2+(z-b-l*v)**2)
  }
  if(inside&&min>best){best=min;site={x,z,r:Math.sqrt(min)}}
 }
 return site
}

// Bounded batches prevent large districts from requiring many simultaneous
// arrays of boxed JS numbers, while preserving a stable per-source index.
function assembler(T,group,mat,label,detail){
 let cladding=[],rows=[]
 let pos=[],surface=[],batch=[],uv=[],keys=[],total=0,serial=0
 const count=()=>total+pos.length/9
 function flush(){
  if(!pos.length)return
  const g=new T.BufferGeometry()
  for(const [k,a,n] of [['position',pos,3],['facade',surface,3],['detail',batch,4],['bay',uv,4],['wayIndex',keys,1]])
   g.setAttribute(k,new T.Float32BufferAttribute(a,n))
  if(cladding.length)g.setAttribute('cladding',new T.Uint8BufferAttribute(cladding,4,true))
  detail.register(g,rows)
  rows=[]
  cladding=[]
  const mesh=new T.Mesh(g,mat)
  mesh.name=label+(serial?' '+serial:'')
  group.add(mesh);serial++;total+=pos.length/9
  pos=[];surface=[];batch=[];uv=[];keys=[]
 }
 function add({index,poly,edges,faces,type,seed,base,min,ground,H,levels,samples,budget,system}){
  if(pos.length>360000)flush()
  const begin=count()
  const Y=base+H,L=base+min,storey=H/levels
  const outside=H-min
  function tri(a,b,c,role,w=1,u=0,v=1,x0=0,x1=1,x2=1){
   pos.push(...a,...b,...c)
   for(const x of [x0,x1,x2]){
    if(system)cladding.push(system.rgb[0],system.rgb[1],system.rgb[2],system.packed)
    keys.push(index)
    uv.push(x*w,w,u,v)
    batch.push(H,levels,seed,samples)
    surface.push(role,type,base)
   }
  }
  function quad(a,b,c,d,role,w=1,u=0,v=1){
   tri(a,b,c,role,w,u,v);tri(c,d,a,role,w,u,v,1,0,0)
  }
  const top=poly.map(([x,z])=>[x,Y,z])
  for(const [i,j,k]of faces){
   tri(top[i],top[j],top[k],1)
   if(min>0)tri(...[k,j,i].map(q=>[poly[q][0],L,poly[q][1]]),8)
  }
  for(const {x,z,u,v,w}of edges){
   const b=x+u*w,d=z+v*w
   quad([x,L,z],[b,L,d],[b,Y,d],[x,Y,z],0,w,u,v)
   if(min===0&&ground<base-.001)quad([x,ground-.08,z],[b,ground-.08,d],[b,L,d],[x,L,z],5)
  }
  const shell=count()-begin, used=()=>count()-begin-shell
  function result(){return {shellTriangles:shell,detailTriangles:used(),triangles:shell+used()}}
  if(budget<12||outside<2.5)return result()
  function box(e,mid,length,offset,depth,y,height,part){
   if(used()+12>budget||length<.01||height<.01||y<L-.001)return
   const {x,z,u,v,nx,nz}=e
   const pt=(a,b,c)=>[x+u*(mid+a*length)+nx*(offset+b*depth),y+c*height,z+v*(mid+a*length)+nz*(offset+b*depth)]
   const q=[[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]]
   const lo=q.map(([a,b])=>pt(a,b,0)),hi=q.map(([a,b])=>pt(a,b,1))
   quad(...lo,part);quad(...hi,part)
   for(let j=0;j<4;j++){const k=(j+1)%4;quad(lo[j],lo[k],hi[k],hi[j],part)}
  }
  const facesByWidth=edges.filter(e=>!e.hole&&e.w>2.5).sort((a,b)=>b.w-a.w)
  const retail=type===1,hall=type===2,residence=type===11,stone=type===3
  const tallest=facesByWidth[0], r=H>15&&tallest?inset(edges):null
  if(r){
   const e={...tallest,x:r.x,z:r.z}, s=Math.min(r.r,19.5)
   const rise=Math.min(6,storey*.86,2+s*.23,outside*.16)
   if(H>80&&seed<.36){
    box(e,0,1.24*s,0,1.07*s,Y,rise*.58,9)
    box(e,0,1.13*s,0,.95*s,Y+rise*.58,rise*.38,6)
    box(e,0,1.18*s,0,1.02*s,Y+rise*.96,rise*.04,4)
   }else if(retail&&seed>.46){
    box(e,0,1.29*s,0,.71*s,Y,rise*.61,9)
    for(let i=-2;i<=2;i++)box(e,i*.29*s,.14,0,.75*s,Y+rise*.61,.18,2)
   }else{
    box(e,0,s*(.57+.66*seed),0,s*.64,Y,rise*.69,6)
    box(e,0,s*(.61+.66*seed),0,s*.70,Y+rise*.69,.24,2)
   }
   if(budget>270)for(const k of [-1,1])for(let j=-1;j<=1;j++){
    box(e,j*s*.33,s*.28,s*.66*k,s*.19,Y,.37*rise,6)
    box(e,j*s*.33,s*.25,s*.66*k,s*.16,Y+.37*rise,.16,3)
   }
  }
  const permanent=pos.length/3
  for(const e of facesByWidth){
   const {w}=e
   box(e,w/2,w,.08,hall?1.12:.72,Y-.41,.41,2)
   if(H>60&&seed>.68)box(e,w/2,w,.39,.18,Y-1.47,.23,4)
  }
  for(const e of facesByWidth){
   const {w}=e
   if(w>10&&outside>10){
    const ledge=L+(hall?7.1:retail?5.9:5.1)
    box(e,w/2,w*.82,retail?1.51:1.1,retail?3.28:2.39,ledge,.40,2)
    box(e,w/2,w*.81,retail?3.16:2.32,.10,ledge+.04,.094,4)
   }
  }
  const medium=pos.length/3
  const perimeter=facesByWidth.reduce((s,e)=>s+e.w,0)
  const pitch=Math.max(12*perimeter/Math.max(.5,(budget-used())*.51),retail?2.23:hall?6.1:stone?3.82:2.84)
  for(const e of facesByWidth){
   const {w}=e,n=Math.max(1,Math.round(w/pitch))
   if(used()+12>budget)break
   const start=L+Math.min(outside*.09,retail?.38:hall?.18:5)
   for(let i=0;i<=n;i++){
    const edge=i===0||i===n
    const d=hall?.87:retail?.55:type===6?.47:.28
    const width=hall?.58:stone?.61:edge?.26:type===6?.23:.142
    box(e,width*.48+(w-width*.96)*i/n,width,d*.37,d,start,Y-start-.36,edge&&retail?5:2)
   }
   if(hall||retail){
    const col=Math.ceil(w/(hall?15:9))
    for(let i=0;i<col&&used()+12<=budget;i++)
     box(e,(i+.5)*w/col,retail?1.14:1.42,.43,1.02,L+.01,outside-.34,5)
   }
  }
  const bands=Math.floor((budget-used())/Math.max(12,facesByWidth.length*12*(residence?2:1)))
  const step=Math.ceil(levels/Math.max(1,bands))
  for(let j=step;j<levels;j+=step){
   const y=base+j*storey
   if(y<L+.56||y>Y-.5)continue
   for(const e of facesByWidth){
    const {w}=e,wide=residence||j%4===0
    box(e,w*.5,w,residence?.49:.11,residence?1.22:wide?.46:.26,y-.14,wide?.25:.125,wide?2:3)
    if(residence)box(e,w*.5,w,1.03,.10,y+.21,.74,9)
   }
  }
  const end=pos.length/3
  if(end>permanent)rows.push({first:(begin-total)*3,base:permanent,medium,end})
  // Fit inferred service volumes into the supplied top elevation.
  let high=Y
  for(let i=(begin-total)*9+1;i<pos.length;i+=3)high=Math.max(high,pos[i])
  if(high>Y)for(let i=(begin-total)*9+1;i<pos.length;i+=3)
   if(pos[i]>L)pos[i]=L+(pos[i]-L)*(Y-L)/(high-L)
  return result()
 }
 return {add,flush,count}
}

// Input records are [height, [[east,north],...], triangleIndices, id, tags, ringLens].
// A planner row refers to stage.context by index, or by a unique ID when
// the index is absent. Horizon indices are independent of the core indices.
export function buildDistrictBuildings({T,stage,city,excludeIndices=[],groundAt=()=>0,
  haze=.00029,skyMist=[.062,.091,.148],lightMist=[.236,.135,.134],
  sun=[.876,.065,-.48],baseSamples=8,baseDetails=64}={}){
 if(!T||!Array.isArray(stage?.context))throw Error('Pass Three and stage.context')
 if(!Number.isSafeInteger(baseDetails)||baseDetails<0||!Number.isSafeInteger(baseSamples)||baseSamples<0)
  throw Error('Expected nonnegative default budgets')
 const group=new T.Group(),field=fieldBuilder(T)
 group.name='District buildings'
 const axis=new T.Vector3()
 function setSun(x,y,z){
  if(Array.isArray(x))[x,y,z]=x
  else if(x&&typeof x==='object')({x,y,z}=x)
  if(!Number.isFinite(x+y+z)||Math.hypot(x,y,z)<1e-8)throw Error('Invalid sun direction')
  axis.set(x,y,z).normalize()
 }
 setSun(sun)
 const uniforms={sunAxis:{value:axis},skyMist:{value:new T.Vector3(...skyMist)},lightMist:{value:new T.Vector3(...lightMist)},
  districtH:{value:field.texture},haze:{value:haze},process:{value:0},front:{value:0},
  lowEnv:{value:null},highEnv:{value:null},hasEnv:{value:false}}
 function setEnvironment(low,high=low){
  uniforms.lowEnv.value=low?.texture??low??null
  uniforms.highEnv.value=high?.texture??high??null
  uniforms.hasEnv.value=!!(uniforms.lowEnv.value&&uniforms.highEnv.value)
 }
 function setSweep(value){
  uniforms.process.value=Number.isFinite(value)?1:0
  uniforms.front.value=Number.isFinite(value)?value:0
 }
 const atmosphere=stage.optics?.atmosphere===true
 const mat=new T.ShaderMaterial({uniforms,side:T.DoubleSide,
   vertexShader:atmosphere?backgroundVertex:facadeVertex,fragmentShader:atmosphere?backgroundFragment:facadeFragment})
 const detail=streetDetail(T)
 const focus=assembler(T,group,mat,'Focus',detail),normal=assembler(T,group,mat,'District',detail),far=assembler(T,group,mat,'Horizon',detail)
 const selected=new Map(),excluded=new Set(excludeIndices)
 const key=s=>String(s).replace(/^w(?=\d+$)/,'')
 for(const row of stage.priority||[]){
  if(!row||row.selected===false)continue
  const index=row.index??stage.context.findIndex(b=>key(b[3])===key(row.id))
  if(!Number.isInteger(index)||index<0||index>=stage.context.length||selected.has(index))
   throw Error('Missing or duplicate focus building '+row.id)
  for(const n of [row.renderBudget,row.modelBudget])if(!Number.isSafeInteger(n)||n<0)throw Error('Bad focus budget '+row.id)
  selected.set(index,row)
 }
 const diagnostics={core:0,horizon:0,count:0,omitted:0,excluded:0,objects:[],
  modelBudget:0,renderBudget:0,samples:0,detailTriangles:0,shellTriangles:0,
  units:{model:'additional triangles after the shell',render:'height samples per facade fragment, maximum 32 per building'}}
 if(atmosphere)diagnostics.cladding={taggedColours:0,families:Object.fromEntries(families.map(k=>[k,0])),
  coatings:Object.fromEntries(coatings.map(([k])=>[k,0])),panels:Object.fromEntries(panels.map(([k])=>[k,0]))}
 function populate(records,distant){
  for(const [index,record] of records.entries()){
   const [H,pts,src,k,meta,ringLens]=record
   const row=distant?null:selected.get(index)
   const tags={...meta,...row?.tags}
   if(!(Number.isFinite(H)&&H>.01&&H<10000)||!Array.isArray(pts)||pts.length<3||
     tags.location==='underground'||tags.building==='underground'||tags.building==='no'||
     !pts.every(p=>Number.isFinite(p?.[0])&&Number.isFinite(p?.[1]))){
    diagnostics.omitted++;continue
   }
   const poly=pts.map(([x,y])=>[x,-y])
   const lens=ringLens?.length?ringLens:[poly.length]
   if(!lens.every(n=>Number.isInteger(n)&&n>=3)||lens.reduce((s,n)=>s+n,0)!==poly.length)
    throw Error('Invalid outer and courtyard ring lengths at '+index)
   let offset=0
   const rings=Array.from(lens,size=>poly.slice(offset,offset+=size))
   const edges=rings.flatMap((ring,j)=>border(ring,j>0))
   const faces=facesFor(src,poly,rings)
   if(edges.length<3||!faces.length){diagnostics.omitted++;continue}
   const id=row?.id??k??index
   const seed=variation(String(id)+'@'+poly[0].join(','))
   const type=styleFor(tags,H,seed,edges)
   const levels=Math.max(1,Math.min(500,Math.round(Number(tags['building:levels'])||H/(H>54?4.05:3.21))))
   const min=Math.max(0,tags.min_height==null?H*(Number(tags['building:min_level'])||0)/levels:parseFloat(tags.min_height)||0)
   if(min>=H){diagnostics.omitted++;continue}
   let ground=Infinity,base=-Infinity
   for(const [x,z]of poly){
    const v=groundAt(x,z)
    if(!Number.isFinite(v))throw Error('Nonfinite terrain at building '+id)
    ground=Math.min(ground,v);base=Math.max(base,v)
   }
   field.paint(rings,base+H)
   if(!distant&&excluded.has(index)){diagnostics.excluded++;continue}
   const budget=row?row.modelBudget:distant?0:H>55?baseDetails:H>15?Math.min(12,baseDetails):0
   const samples=Math.min(32,row?row.renderBudget:distant?0:baseSamples)
   const builder=distant?far:row?focus:normal
   const system=atmosphere?facadePlan(tags,type,seed):null
   if(system){
    diagnostics.cladding.families[families[system.kind]]++
    diagnostics.cladding.coatings[coatings[system.coat][0]]++
    diagnostics.cladding.panels[panels[system.panel][0]]++
    if(system.tagged)diagnostics.cladding.taggedColours++
   }
   const info=builder.add({index,poly,edges,faces,type,seed,base,min,ground,H,levels,samples,budget,system})
   diagnostics[distant?'horizon':'core']++
   diagnostics.shellTriangles+=info.shellTriangles
   if(row){
    diagnostics.count++
    diagnostics.objects.push({index,id,rank:row.rank,style:type,levels,levelsFromTag:!!tags['building:levels'],
     height:H,base,minHeight:min,modelBudget:budget,renderBudget:row.renderBudget,samples,...info})
    diagnostics.modelBudget+=budget;diagnostics.renderBudget+=row.renderBudget
    diagnostics.samples+=samples;diagnostics.detailTriangles+=info.detailTriangles
   }
  }
 }
 populate(stage.context,false)
 populate(stage.horizon||[],true)
 focus.flush();normal.flush();far.flush()
 diagnostics.focusTriangles=focus.count()
 diagnostics.triangles=focus.count()+normal.count()+far.count()
 diagnostics.meshes=group.children.length
 city?.add(group)
 function dispose(){
  if(group.parent)group.parent.remove(group)
  for(const child of group.children)child.geometry.dispose()
  field.texture.dispose();mat.dispose()
 }
 return {group,heightMap:field.texture,diagnostics,setEnvironment,setSun,setSweep,dispose,detail}
}
