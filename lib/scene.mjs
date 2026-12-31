import {ShapeUtils,Vector2} from '../vendor/polygon.mjs'
import {adorn} from './quay.mjs'
import {roofCutter} from './roof.mjs'
import {facade} from './facades.mjs'
const finite=Number.isFinite
const hash=s=>[...s].reduce((n,c)=>Math.imul(n^c.charCodeAt(0),16777619)>>>0,2166136261)
function length(s){
 if(typeof s==='number')return s>0?s:0
 const m=String(s).trim().match(/^(\d+(?:\.\d+)?)\s*(m|ft|')?$/i)
 return m?+m[1]*(m[2]&&m[2].toLowerCase()!=='m'?.3048:1):0
}
const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
const size=r=>r.reduce((v,a,i)=>v+cross([0,0],a,r[(i+1)%r.length]),0)/2
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])
const lerp=(a,b,t)=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]
const at=(p,z)=>[p[0],p[1],z]
const tint={clay:0xcb805e,cream:0xf3e2c2,chalk:0xf9f3df,sand:0xdec5a0,teal:0x86a7a3,rust:0xb6664e,tower:0x729295}
export function model(input,{assume=0,example=false,landmark=null,collect=null,focus=null,photoHeights=null,roof=null}={}){
 if(input.type!=='FeatureCollection'||!Array.isArray(input.features))throw Error('Expected GeoJSON FeatureCollection')
 if(input.features.length>12000)throw Error('Crop a smaller district first (maximum 12000 features)')
 const local=input.coordinates==='local-m',items=[],issues=[],ids=new Set(),raw=[]
 const reject=(id,reason)=>issues.push({id,reason})
 let points=0
 for(const [k,f] of input.features.entries()){
  const id=String(f?.id??f?.properties?.id??'row-'+k),p=f?.properties||{},g=f?.geometry
  if(!id.trim()){reject(id,'invalid-id');continue}
  if(ids.has(id)){reject(id,'duplicate-id');continue}
  ids.add(id)
  if(!g||!['Polygon','LineString'].includes(g.type)){reject(id,'use-Polygon-or-LineString');continue}
  const road=g.type==='LineString'
  if(p.location==='underground'||(!road&&p.building==='underground')){reject(id,'below-ground');continue}
  if(!road&&(p.building==='no'||(!p.building&&!p['building:part']&&!['height','building:levels'].some(s=>s in p)&&p.kind!=='building'))){reject(id,'unclassified-polygon');continue}
  if(road&&(!p.highway&&p.kind!=='road'||['yes','true'].includes(String(p.tunnel))||['yes','true'].includes(String(p.bridge)))){reject(id,'unsupported-line-or-grade-separation');continue}
  const rings=road?[g.coordinates]:g.coordinates
  if(!Array.isArray(rings)||!rings.length||rings.some(r=>!Array.isArray(r)||r.length<(road?2:4)||r.length>4000||r.some(q=>!Array.isArray(q)||!finite(q[0])||!finite(q[1])||(!local&&(Math.abs(q[0])>180||Math.abs(q[1])>85)))||(!road&&dist(r[0],r.at(-1))>1e-8))){reject(id,'invalid-or-open-coordinates');continue}
  for(const r of rings){points+=r.length;if(points>100000)throw Error('Crop to 100000 source vertices');raw.push(...r)}
  items.push({id,p,road,rings})
 }
 if(!items.length)throw Error('No supported features. '+JSON.stringify(issues.slice(0,6)))
 function bounds(points){
  let x=Infinity,y=x,u=-x,v=-x
  for(const [a,b]of points){x=Math.min(x,a);y=Math.min(y,b);u=Math.max(u,a);v=Math.max(v,b)}
  return [x,y,u,v]
 }
 const [a,b,c,d]=bounds(raw),origin=local?[0,0]:[(a+c)/2,(b+d)/2]
 const project=([x,y])=>local?[x,y]:[(x-origin[0])*111195.08*Math.cos(origin[1]*Math.PI/180),(y-origin[1])*111195.08]
 const [left,bottom,right,upper]=bounds(raw.map(project))
 const grid=input.terrain
 if(grid&&!local)throw Error('Use local-m coordinates with a terrain grid')
 const [west,south,east,north]=grid?.bounds??[left-14,bottom-14,right+14,upper+14]
 if(![west,south,east,north].every(x=>finite(x)&&Math.abs(x)<1e5)||west>=east||south>=north||west>left||south>bottom||east<right||north<upper)throw Error('Invalid metric bounds or features outside terrain')
 const span=Math.max(east-west,north-south)
 if(span>5000)throw Error('Crop to a local district under 5 km including margins')
 const h=grid?grid.heights:[[0,0],[0,0]]
 if(!Array.isArray(h)||h.length<2||!Array.isArray(h[0])||h[0].length<2||h.length*h[0].length>120000||h.some(r=>!Array.isArray(r)||r.length!==h[0].length||r.some(x=>!finite(x)||Math.abs(x)>10000)))throw Error('Invalid terrain grid')
 const nx=h[0].length-1,ny=h.length-1,dx=(east-west)/nx,dy=(north-south)/ny
 function ground(x,y){
  const i=Math.min(nx,Math.max(0,(x-west)/dx)),j=Math.min(ny,Math.max(0,(y-south)/dy))
  const u=Math.min(nx-1,Math.floor(i)),v=Math.min(ny-1,Math.floor(j)),s=i-u,t=j-v
  return (1-Math.max(s,t))*h[v][u]+Math.min(s,t)*h[v+1][u+1]+(s>t?(s-t)*h[v][u+1]:(t-s)*h[v+1][u])
 }
 const meshes={},stats={buildings:0,roads:0,known:0,estimated:0,unknown:0},objects=[],marks=[]
 let triangles=0
 function tri(layer,A,B,C,color){
  if(++triangles>450000)throw Error('Triangle budget exceeded, crop the input')
  const m=meshes[layer]??={positions:[],colors:[]}
  const r=(color>>16&255)/255,g=(color>>8&255)/255,b=(color&255)/255
  for(const [x,y,z] of [A,B,C]){
   if(!finite(x+y+z)||!finite(color))throw Error('Invalid geometry on '+layer)
   m.positions.push(x,z,-y);m.colors.push(r,g,b)
  }
 }
 function quad(l,a,b,c,d,s){tri(l,a,b,c,s);tri(l,a,c,d,s)}
 function box(l,x,y,z,w,d,h,c){
  const a=[x-w/2,y-d/2,z],b=[x+w/2,y-d/2,z],e=[x+w/2,y+d/2,z],f=[x-w/2,y+d/2,z]
  const v=[a,b,e,f],t=v.map(p=>at(p,z+h))
  quad(l,...t,c);quad(l,f,e,b,a,c)
  for(let i=0;i<4;i++){const j=(i+1)%4;quad(l,v[i],v[j],t[j],t[i],c)}
 }
 const draw={tri,quad,box,ground}
 // Collect triangles from the same buffers used for export. Ground and the
 // separately imported hero block visibility but earn no facade budget.
 function collectRange(id, layer, offset=0, occluderOnly=false){
   if(!collect)return
   const p=meshes[layer]?.positions
   if(!p||p.length<=offset)return
   const faces=[]
   for(let i=offset;i<p.length;i+=9)faces.push([p.slice(i,i+3),p.slice(i+3,i+6),p.slice(i+6,i+9)])
   if(occluderOnly)while(ids.has(id))id='@'+id
   collect.push({id,triangles:faces,occluderOnly})
 }
 const low=h.reduce((a,row)=>row.reduce((b,z)=>Math.min(b,z),a),Infinity)-Math.min(span*.032,10)
 const pt=(x,y)=>[west+x*dx,south+y*dy,h[y][x]]
 const edge=(p,q)=>quad('cut',at(p,low),at(q,low),q,p,0xd2bfa0)
 for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
  const a=pt(i,j),b=pt(i+1,j),c=pt(i+1,j+1),d=pt(i,j+1)
  quad('terrain',a,b,c,d,0xe6dfca)
  if(!j)edge(a,b);if(!i)edge(d,a);if(i===nx-1)edge(b,c);if(j===ny-1)edge(c,d)
 }
 quad('cut',[west,south,low],[west,north,low],[east,north,low],[east,south,low],0xc8bdac)
 collectRange('@terrain','terrain',0,true)
 const sample=Math.max(.5,Math.min(3,dx/2,dy/2))
 function strip(A,B,width,offset,z,color){
   const l=dist(A,B),u=(A[1]-B[1])/l,v=(B[0]-A[0])/l,n=Math.ceil(l/sample)
   const point=(t,o)=>{const [x,y]=lerp(A,B,t);return [x+u*o,y+v*o,ground(x+u*o,y+v*o)+z]}
   for(let i=0;i<n;i++){
    const L=offset-width/2,R=offset+width/2
    quad('roads',point(i/n,L),point((i+1)/n,L),point((i+1)/n,R),point(i/n,R),color)
   }
 }
 for(const {id,p,road,rings} of items){
  const paths=rings.map(r=>r.map(project).filter((p,i,a)=>!i||dist(a[i-1],p)>.001))
  if(road){
   const w=length(p.width)||6
   if(w>60||w<.25||paths[0].length<2){reject(id,'invalid-road');continue}
   const r=paths[0];let maxGrade=0
   for(let i=1;i<r.length;i++){
    const A=r[i-1],B=r[i],n=Math.ceil(dist(A,B)/sample)
    for(let j=1;j<=n;j++){
     const a=lerp(A,B,(j-1)/n),b=lerp(A,B,j/n)
     maxGrade=Math.max(maxGrade,Math.abs(ground(...a)-ground(...b))/dist(a,b))
    }
    strip(A,B,w,0,.085,0x777e7c)
    if(example){
     for(const side of [-1,1])strip(A,B,.22,side*(w/2-.36),.119,0xeddfbc)
     for(let k=0;k<dist(A,B)-5;k+=9)strip(lerp(A,B,k/dist(A,B)),lerp(A,B,(k+3)/dist(A,B)),.17,0,.13,0xffe4ad)
    }
   }
   stats.roads++;objects.push({id,kind:'road',width:w,widthSource:length(p.width)?'field':'default',maxGrade:+maxGrade.toFixed(4)})
   if(maxGrade>.2)reject(id,'check-grade')
   continue
  }
  for(const r of paths)r.pop()
  if(paths.some(r=>r.length<3||Math.abs(size(r))<.3)){reject(id,'degenerate-ring');continue}
  const [ring,...holes]=paths
  const area=Math.abs(size(ring))-holes.reduce((s,r)=>s+Math.abs(size(r)),0)
  const toV=r=>r.map(([x,y])=>new Vector2(x,y))
  const faces=ShapeUtils.triangulateShape(toV(ring),holes.map(toV)),all=paths.flat()
  const measured=faces.reduce((s,[a,b,c])=>s+Math.abs(cross(all[a],all[b],all[c]))/2,0)
  if(!faces.length||Math.abs(area-measured)>Math.max(.001,area*1e-6)){reject(id,'triangulation-area-mismatch');continue}
  const level=Number(p['building:levels']),known=length(p.height)
  const photo=photoHeights?.get(id)
  const height=known||photo||(Number.isInteger(level)&&level>0?level*3.2:assume)
  if(height>900||height<0){reject(id,'height-out-of-range');continue}
  const source=known?'field':photo?'photo-estimate':level>0&&Number.isInteger(level)?'levels':height?'assumed':'unknown'
  const loops=paths.map(r=>r.flatMap((a,i)=>{
   const b=r[(i+1)%r.length],n=Math.ceil(dist(a,b)/sample)
   if(n>10000)throw Error('Oversized edge')
   return Array.from({length:n},(_,j)=>lerp(a,b,j/n))
  }))
  const heights=loops.flat().map(p=>ground(...p))
  const base=heights.reduce((s,v)=>Math.max(s,v),-Infinity),rise=base-heights.reduce((s,v)=>Math.min(s,v),Infinity)
  const top=base+height,seed=hash(id),style=Object.hasOwn(tint,p.style)?p.style:['sand','cream','chalk','clay','teal'][seed%5]
  const shape=roof?.id===id?roofCutter(roof):null
  const start=meshes.buildings?.positions.length??0
  for(const [a,b,c] of faces){
   const vertex=i=>at(all[i],height?top:ground(...all[i])+.08)
   const col=height?(style==='tower'?0xbad4cd:0xf0e3ca):0xd19059
   if(shape){
    for(const face of shape([a,b,c].map(i=>[all[i][0],top,-all[i][1]]),true))
     tri('buildings',...face.map(([x,y,z])=>[x,-z,y]),col)
   }else tri('buildings',vertex(a),vertex(b),vertex(c),col)
  }
  if(height){
   for(const r of loops)for(let i=0;i<r.length;i++){
    const a=r[i],b=r[(i+1)%r.length]
    const A=at(a,base),B=at(b,base)
    if(rise>.001)quad('base',at(a,ground(...a)-.08),at(b,ground(...b)-.08),B,A,0xb3a694)
    if(shape){
     const corners=[A,B,at(b,top),at(a,top)].map(([x,y,z])=>[x,z,-y])
     for(const indices of [[0,1,2],[0,2,3]])
      for(const face of shape(indices.map(j=>corners[j])))
       tri('buildings',...face.map(([x,y,z])=>[x,-z,y]),tint[style])
    }else quad('buildings',A,B,at(b,top),at(a,top),tint[style])
   }
   if(!collect&&!holes.length){
    const allocation=focus?.get(id)
    const extra={ring,base,top:shape?Math.min(...roof.profile.map(v=>v[1])):top,style,seed,flat:false}
    if(!focus)facade(draw,extra)
    else if(allocation){
      const startCount=triangles
      const room=n=>triangles-startCount+n<=allocation.modelBudget
      facade({quad(...args){if(room(2))quad(...args)},box(...args){if(room(12))box(...args)}},
             {...extra,limit:allocation.modelBudget})
      allocation.detailTriangles=triangles-startCount
    }
   }
   const [l,s,r,n]=bounds(ring)
   marks.push({name:'Building '+id,x:(l+r)/2,y:(s+n)/2,z:base+height*.44,d:Math.max(45,2.6*height,2.1*(r-l+n-s)),el:.5})
  }
  collectRange(id,'buildings',start)
  if(focus?.has(id)){
   const row=focus.get(id)
   row.detailTriangles??=0
   row.surface={start,end:meshes.buildings.positions.length}
  }
  if(!height)reject(id,'height-unknown')
  if(rise>4)reject(id,'check-exposed-base')
  stats.buildings++;stats[known?'known':height?'estimated':'unknown']++
  objects.push({id,kind:'building',height:height||null,source,area:+area.toFixed(2),base:+base.toFixed(2),exposed:+rise.toFixed(2)})
 }
 if(!objects.length)throw Error('No usable objects. '+JSON.stringify(issues.slice(0,6)))
 if(example&&!collect)adorn(draw)
 const landmarks=example?[...(input.viewpoints??[])]:marks.sort((a,b)=>b.z-a.z).slice(0,5)
 let asset
 if(landmark){
   const [x,y,width]=landmark.coords,r=width/2
   if(x-r<west||x+r>east||y-r<south||y+r>north)throw Error('Landmark outside district bounds')
   const z=ground(x,y)
   const before=new Map(Object.entries(meshes).map(([k,v])=>[k,v.positions.length]))
   const added=landmark.importGlb(landmark.bytes,draw,{x,y,z,width})
   if(collect)for(const layer of Object.keys(meshes))collectRange('@hero:'+layer,layer,before.get(layer)||0,true)
   asset={x,y,z,sha256:landmark.sha256,...added}
   landmarks.unshift({name:'Landmark',x,y,z:z+asset.height*.44,d:Math.max(20,width*3,asset.height*2.4),el:.39})
 }
 const city={title:String(input.name||'Local district').slice(0,90),center:[(west+east)/2,(south+north)/2],span,meshes,landmarks,stats}
 return {city,report:{mode:example?'synthetic':local?'local-m':'lonlat-local-approximation',origin,asset,ground:grid?'provided-grid':'flat',stats,triangles,objects,issues,skipped:input.features.length-objects.length}}
}
