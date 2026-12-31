// Source-envelope checks. All clipping and distances use local metres.
// Triangulate each footprint once, including its holes, then intersect only
// nearby triangles. No renderer, third-party service or scene edits involved.
import {ShapeUtils,Vector2} from '../vendor/polygon.mjs'

const EPS=1e-7,AREA=1e-6
const finite=Number.isFinite
const round=x=>+x.toFixed(6)
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]]
const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
const lerp=(a,b,t)=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]
const length=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])
const edges=ring=>ring.map((p,i)=>[p,ring[(i+1)%ring.length]])
const area=p=>Math.abs(p.reduce((v,a,i)=>v+cross(p[0],a,p[(i+1)%p.length]),0))*.5
const yes=v=>v!=null&&!['0','no','false',''].includes(String(v).toLowerCase())
function metres(value){
 const match=String(value??'').trim().match(/^(\d+(?:\.\d+)?)\s*(m|ft|')?$/i)
 if(!match)return NaN
 return Number(match[1])*(match[2]&&match[2].toLowerCase()!=='m'?.3048:1)
}
function bounds(points){
 let x=Infinity,y=x,X=-x,Y=-x
 for(const [u,v] of points){x=Math.min(x,u);X=Math.max(X,u);y=Math.min(y,v);Y=Math.max(Y,v)}
 return [x,y,X,Y]
}
const near=(a,b,gap=0)=>a[0]<=b[2]+gap&&a[2]+gap>=b[0]&&a[1]<=b[3]+gap&&a[3]+gap>=b[1]

// Balanced bounds tree indexed by source rows. Queries only visit buildings,
// so road-road intersections never generate candidates.
function tree(rows){
 const box=bounds(rows.flatMap(({box:b})=>[[b[0],b[1]],[b[2],b[3]]]))
 if(rows.length<=8)return {box,rows}
 const k=box[2]-box[0]>=box[3]-box[1]?0:1
 rows.sort(({box:a},{box:b})=>(a[k]+a[k+2])-(b[k]+b[k+2]))
 const mid=rows.length>>1
 return {box,left:tree(rows.slice(0,mid)),right:tree(rows.slice(mid))}
}
function visit(node,box,gap,fn){
 if(!near(node.box,box,gap))return
 if(node.rows){
  for(const row of node.rows)if(near(row.box,box,gap))fn(row)
 }else{
  visit(node.left,box,gap,fn);visit(node.right,box,gap,fn)
 }
}

function foot(p,a,b){
 const [u,v]=sub(p,a),[x,y]=sub(b,a)
 return lerp(a,b,Math.max(0,Math.min(1,(u*x+v*y)/(x*x+y*y))))
}
function touches(a,b,c,d){
 if(!near(bounds([a,b]),bounds([c,d]),EPS))return false
 if(cross(a,b,c)*cross(a,b,d)<0&&cross(c,d,a)*cross(c,d,b)<0)return true
 return length(foot(a,c,d),a)<=EPS||length(foot(b,c,d),b)<=EPS||
        length(foot(c,a,b),c)<=EPS||length(foot(d,a,b),d)<=EPS
}
function inside([x,y],ring){
 let hit=false
 for(const [[a,b],[c,d]] of edges(ring)){
  if((b>y)!==(d>y)&&x<a+(c-a)*(y-b)/(d-b))hit=!hit
 }
 return hit
}
const face=points=>({points,box:bounds(points)})
function polygon(rings){
 const [outer,...holes]=rings,all=rings.flat()
 const segments=rings.map(edges)
 for(const [i,ring] of rings.entries()){
  if(ring.length<3||area(ring)<AREA)throw Error('degenerate-ring')
  if(i&&(!inside(ring[0],outer)||holes.some(h=>h!==ring&&inside(ring[0],h))))throw Error('invalid-hole')
  const line=segments[i]
  for(const [j,[a,b]] of line.entries()){
   const c=ring[(j+2)%ring.length]
   if(length(foot(a,b,c),a)<EPS||length(foot(c,a,b),c)<EPS)throw Error('folded-edge')
   for(let k=j+2;k<line.length;k++){
    if(!j&&k===line.length-1)continue
    if(touches(a,b,...line[k]))throw Error('self-intersection')
   }
   for(let k=0;k<i;k++)if(segments[k].some(s=>touches(a,b,...s)))throw Error('intersecting-rings')
  }
 }
 const vectors=r=>r.map(([x,y])=>new Vector2(x,y))
 const faces=ShapeUtils.triangulateShape(vectors(outer),holes.map(vectors)).map(f=>face(f.map(i=>all[i])))
 const size=area(outer)-holes.reduce((a,h)=>a+area(h),0)
 if(size<AREA||Math.abs(faces.reduce((a,f)=>a+area(f.points),0)-size)>Math.max(AREA,size*1e-6))
  throw Error('triangulation-area-mismatch')
 return {size,faces,box:bounds(outer),segments:segments.flat()}
}

// Clip a convex subject to the three inward half planes of a triangle.
// Discard zero-area contacts. Keep a witness inside one actual overlap.
function clip(subject,[p,q,r]){
 const orientation=Math.sign(cross(p,q,r))
 if(!orientation)return []
 let poly=subject
 for(const [a,b] of [[p,q],[q,r],[r,p]]){
  const next=[]
  let u=poly.at(-1),du=orientation*cross(a,b,u)
  for(const v of poly){
   const dv=orientation*cross(a,b,v)
   if((du<0)!==(dv<0))next.push(lerp(u,v,du/(du-dv)))
   if(dv>=0)next.push(v)
   u=v;du=dv
  }
  if(next.length<3)return []
  poly=next
 }
 return poly
}
function intersection(A,B){
 let size=0,best=0,at
 for(const a of A.faces)for(const b of B.faces){
  if(!near(a.box,b.box))continue
  const pts=clip(a.points,b.points),value=area(pts)
  size+=value
  if(value>best){
   best=value
   at=pts.reduce(([x,y],[u,v])=>[x+u/pts.length,y+v/pts.length],[0,0]).map(round)
  }
 }
 return {size,at}
}
function distance(A,B,max){
 let gap=max,at
 for(const [a,b] of A.segments)for(const [c,d] of B.segments){
  if(!near(bounds([a,b]),bounds([c,d]),gap))continue
  if(touches(a,b,c,d))return {gap:0}
  for(const [p,q] of [[a,foot(a,c,d)],[b,foot(b,c,d)],[c,foot(c,a,b)],[d,foot(d,a,b)]]){
   const value=length(p,q)
   if(value<gap){gap=value;at=lerp(p,q,.5).map(round)}
  }
 }
 return {gap,at}
}
function ribbon(path,w){
 const strips=[]
 for(let i=1;i<path.length;i++){
  const a=path[i-1],b=path[i],len=length(a,b)
  const dx=(a[1]-b[1])*w/(2*len),dy=(b[0]-a[0])*w/(2*len)
  const left=([x,y])=>[x+dx,y+dy],right=([x,y])=>[x-dx,y-dy]
  const p=[left(a),right(a),right(b),left(b)]
  strips.push({box:bounds(p),faces:[face([p[0],p[1],p[2]]),face([p[2],p[3],p[0]])],index:i-1})
 }
 return {strips,box:bounds(strips.flatMap(s=>[s.box.slice(0,2),s.box.slice(2)]))}
}

// Same split-cell interpolation and maximum edge support as the ordinary
// district build. Height and min_height are offsets from the same datum.
function terrain(grid,local){
 if(!grid)return ()=>0
 if(!local)throw Error('Terrain requires local-m coordinates')
 const h=grid.heights
 if(!Array.isArray(h)||h.length<2||!Array.isArray(h[0])||h[0].length<2||
   h.length*h[0].length>120000||h.some(row=>!Array.isArray(row)||row.length!==h[0].length||
    row.some(x=>!finite(x)||Math.abs(x)>10000)))throw Error('Invalid terrain grid')
 const [west,south,east,north]=grid.bounds??[]
 if(![west,south,east,north].every(x=>finite(x)&&Math.abs(x)<1e5)||west>=east||south>=north)
  throw Error('Invalid terrain bounds')
 const nx=h[0].length-1,ny=h.length-1,dx=(east-west)/nx,dy=(north-south)/ny
 const step=Math.max(.5,Math.min(3,dx/2,dy/2))
 const height=([x,y])=>{
  const i=(x-west)/dx,j=(y-south)/dy
  if(i<0||j<0||i>nx+EPS||j>ny+EPS)throw Error('outside-terrain')
  const u=Math.min(nx-1,Math.floor(i)),v=Math.min(ny-1,Math.floor(j)),s=i-u,t=j-v
  return (1-Math.max(s,t))*h[v][u]+Math.min(s,t)*h[v+1][u+1]+(s>t?(s-t)*h[v][u+1]:(t-s)*h[v+1][u])
 }
 return segments=>{
  let base=-Infinity
  for(const [a,b] of segments){
   const n=Math.ceil(length(a,b)/step)
   for(let i=0;i<n;i++)base=Math.max(base,height(lerp(a,b,i/n)))
  }
  return base
 }
}
function elevations(tags,datum){
 const levels=Number(tags['building:levels']),minLevels=Number(tags['building:min_level']??0)
 const floors=Number.isInteger(levels)&&levels>0
 const supplied=metres(tags.height)
 const top=supplied>0?supplied:floors?levels*3.2:null
 const low=tags.min_height!=null?metres(tags.min_height):minLevels*(floors?top/levels:3.2)
 if(!finite(low)||low<0||low>900||(top!==null&&(!finite(top)||top>900||top<=low)))
  throw Error('invalid-elevation-range')
 return {base:datum+low,top:top===null?null:datum+top,raised:low>0,
  heightSource:supplied>0?'field':floors?'levels':'unknown',
  baseSource:tags.min_height!=null?'min_height':minLevels>0?'building:min_level':'ground'}
}
function interval(b){
 return {id:b.id,minM:round(b.base),maxM:b.top===null?null:round(b.top),
  baseSource:b.baseSource,heightSource:b.heightSource}
}
function roadWidth(p){
 const width=metres(p.width),estimate=metres(p.estimatedWidth)
 const w=width>0?width:estimate>0?estimate:6
 if(!finite(w)||w>100||w<.25)throw Error('invalid-road-width')
 return {widthM:w,widthSource:width>0?'field':estimate>0?'estimatedWidth':'default'}
}

export function checkSpatial(input,{clearance=0}={}){
 if(input?.type!=='FeatureCollection'||!Array.isArray(input.features)||!input.features.length)
  throw Error('Expected a nonempty GeoJSON FeatureCollection')
 if(input.features.length>12000)throw Error('Crop to 12000 features')
 if(!finite(clearance)||clearance<0||clearance>100)throw Error('Clearance must be 0–100 metres')
 const local=input.coordinates==='local-m',support=terrain(input.terrain,local)
 const issues=[],excluded=[],unknownHeights=[],parts=[],rows=[],used=new Set(),raw=[]
 const bad=(id,reason)=>issues.push({code:'invalid-input',ids:[id],severity:'review',reason,
  action:'Correct this feature in a copy and recheck the source.'})
 for(const [index,f] of input.features.entries()){
  const p=f?.properties??{},g=f?.geometry,id=String(f?.id??p.id??'row-'+index)
  if(!id.trim()||used.has(id)){bad(id,id.trim()?'duplicate-id':'invalid-id');continue}
  used.add(id)
  const road=g?.type==='LineString'
  if(g?.type!=='Polygon'&&!road){bad(id,'use-Polygon-or-LineString');continue}
  if(p.location==='underground'||p.building==='underground'||yes(p.tunnel)||
     (road&&(yes(p.bridge)||yes(p.covered)||Number(p.layer??0)!==0))){
   excluded.push({id,reason:'grade-separated-or-covered'});continue
  }
  const part=yes(p['building:part'])
  if(road?(!p.highway&&p.kind!=='road'):(!part&&(!yes(p.building)&&p.kind!=='building'&&p.height==null&&p['building:levels']==null||p.building==='no'))){
   excluded.push({id,reason:'not-a-building-or-road'});continue
  }
  const rings=road?[g.coordinates]:g.coordinates
  if(!Array.isArray(rings)||!rings.length||rings.some(r=>!Array.isArray(r)||r.length<(road?2:4)||r.length>4000||
    r.some(q=>!Array.isArray(q)||!finite(q[0])||!finite(q[1])||
     (local?Math.max(Math.abs(q[0]),Math.abs(q[1]))>1e5:Math.abs(q[0])>180||Math.abs(q[1])>85))||
    (!road&&length(r[0],r.at(-1))>1e-8))){bad(id,'invalid-or-open-coordinates');continue}
  if(rings.reduce((n,r)=>n+r.length,0)>4000)throw Error('Crop to 4000 vertices per feature')
  for(const r of rings)raw.push(...r)
  if(raw.length>100000)throw Error('Crop to 100000 source vertices')
  rows.push({index,id,p,rings,road,part})
 }
 const [x,y,X,Y]=bounds(raw)
 const origin=local||!raw.length?[0,0]:[(x+X)/2,(y+Y)/2]
 const project=([u,v])=>local?[u,v]:[(u-origin[0])*111195.08*Math.cos(origin[1]*Math.PI/180),(v-origin[1])*111195.08]
 const [l,b,r,t]=bounds(raw.map(project))
 if(Math.max(r-l,t-b)>10000)throw Error('Crop to a 10 km district without antimeridian crossings')
 const buildings=[],roads=[]
 for(const {index,id,p,rings,road,part} of rows){
  const paths=rings.map(r=>r.map(project).filter((p,i,a)=>!i||length(p,a[i-1])>EPS))
  try{
   if(road){
    if(paths[0].length<2)throw Error('degenerate-road')
    const width=roadWidth(p)
    roads.push({id,index,...width,...ribbon(paths[0],width.widthM)})
   }else{
    const shape=polygon(paths.map(path=>path.slice(0,-1)))
    const z=elevations(p,support(shape.segments))
    const parent=p['building:parent']??p.parent
    buildings.push({id,index,part,parent:parent==null?null:String(parent),...shape,...z})
    if(z.top===null)unknownHeights.push(id)
   }
  }catch(err){bad(id,err.message)}
 }
 if(!buildings.length&&!issues.length)throw Error('No building polygons to check')
 const index=tree(buildings.slice()),n=buildings.length
 const summary={buildings:n,roads:roads.length,possiblePairs:n*(n-1)/2+n*roads.length,
  candidatePairs:0,overlaps:0,verticalSeparations:0,partOutlines:0,roadConflicts:0,
  narrowGaps:0,unknownHeights:unknownHeights.length,excluded:excluded.length}
 function candidate(){
  if(++summary.candidatePairs>500000||issues.length+parts.length>50000)
   throw Error('Too many spatial candidates or reports. Crop the source district.')
 }
 for(const a of buildings){
  visit(index,a.box,clearance,b=>{
   if(a.index>=b.index)return
   candidate()
   const ids=[a.id,b.id],low=Math.max(a.base,b.base),high=Math.min(a.top??Infinity,b.top??Infinity)
   const {size,at}=intersection(a,b)
   if(size<=AREA){
    if(clearance&&high-low>EPS){
     const {gap,at}=distance(a,b,clearance)
     if(gap>EPS&&gap<clearance-EPS){
      summary.narrowGaps++
      issues.push({code:'narrow-gap',ids,at,severity:'review',gapM:round(gap),requiredM:clearance,
       action:'Verify surveyed wall positions and the requested lateral gap.'})
     }
    }
    return
   }
   if(a.part!==b.part){
    const [part,whole]=a.part?[a,b]:[b,a]
    if((!part.parent||part.parent===whole.id)&&size>=part.size-Math.max(AREA,part.size*1e-7)){
     parts.push({part:part.id,outline:whole.id,source:part.parent?'declared':'contained'})
     summary.partOutlines++;return
    }
   }
   if(high-low<=EPS){summary.verticalSeparations++;return}
   const shared={ids,at,overlapM2:round(size),intervals:[interval(a),interval(b)]}
   if(a.top===null||b.top===null){
    issues.push({code:'height-unresolved',...shared,severity:'review',verticalM:null,volumeM3:null,
     action:'Supply missing heights before deciding if these envelopes intersect.'})
   }else{
    summary.overlaps++
    issues.push({code:'building-overlap',...shared,severity:'overlap',verticalM:round(high-low),volumeM3:round(size*(high-low)),
     action:'Check for duplicate outlines, untagged parts and incorrect base or roof elevations.'})
   }
  })
 }
 for(const road of roads){
  visit(index,road.box,0,b=>{
   candidate()
   if(b.raised)return
   let peak=AREA,at,segment
   for(const strip of road.strips){
    if(!near(strip.box,b.box))continue
    const hit=intersection(strip,b)
    if(hit.size>peak){peak=hit.size;at=hit.at;segment=strip.index}
   }
   if(!at)return
   summary.roadConflicts++
   issues.push({code:'road-footprint',ids:[b.id,road.id],severity:'review',at,segment,
    segmentOverlapM2:round(peak),widthM:road.widthM,widthSource:road.widthSource,
    action:'Check the road width and confirm grade, arcade or passage tags.'})
  })
 }
 summary.issues=issues.length;summary.reviews=issues.length-summary.overlaps
 return {strictPass:issues.length===0,summary,clearanceM:clearance,projection:local?'local-m':'lonlat-local-approximation',
  origin,terrain:!!input.terrain,issues,unknownHeights,parts,excluded}
}
