// Single-shell arenas. Plane coordinates are metric east/north. Convert to Y-up at upload.
const {cos,sin,exp,sqrt,hypot,PI,min,max,abs}=Math
const tau=2*PI
const length=(a,b)=>hypot(a[0]-b[0],a[1]-b[1])
const cross=(a,b)=>a[0]*b[1]-a[1]*b[0]
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]]
const mix=(a,b,t)=>a.map((x,k)=>x+t*(b[k]-x))
const move=(a,h)=>[a[0],a[1],h]
const around=(c,x,y,t)=>[c[0]+x*cos(t),c[1]+y*sin(t)]
const pairs=points=>points.map((p,i)=>[p,points[(i+1)%points.length]])
const ring=(n,fn)=>Array.from({length:n},(_,i)=>fn(i*tau/n,i))
const clamp=t=>min(1,max(0,t))
const smooth=t=>clamp(t)**2*(3-2*clamp(t))
const tint=(color,v=1)=>[color>>16,(color>>8)&255,color&255].map(x=>min(255,Math.round(x*v)))
function requireValue(ok,msg){if(!ok)throw Error('Shell: '+msg)}
function bounds(points){
  const x=points.map(p=>p[0]),y=points.map(p=>p[1])
  const l=min(...x),r=max(...x),b=min(...y),t=max(...y)
  return {c:[(l+r)/2,(b+t)/2],l,r,b,t,w:r-l,h:t-b}
}
function inside([x,y],points){
  let hit=false
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[i],b=points[j]
    if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])hit=!hit
  }
  return hit
}
function dist([x,y],edges){
  let sq=Infinity
  for(let i=0;i<edges.length;i++){
    const a=edges[i][0],b=edges[i][1],u=b[0]-a[0],v=b[1]-a[1]
    const t=clamp(((x-a[0])*u+(y-a[1])*v)/(u*u+v*v))
    sq=min(sq,(x-a[0]-t*u)**2+(y-a[1]-t*v)**2)
  }
  return sqrt(sq)
}
// Uniform angular correspondence between the track, the lower bowl and the oculus.
function radius(origin,dir,edges){
  let best=Infinity
  for(const [a,b] of edges){
    const e=sub(b,a),p=sub(a,origin),d=cross(dir,e)
    if(abs(d)<1e-10)continue
    const s=cross(p,e)/d,t=cross(p,dir)/d
    if(s>0&&t>=-1e-7&&t<=1+1e-7)best=min(best,s)
  }
  requireValue(Number.isFinite(best),'outline must surround the pitch')
  return best
}
function readRing(path){
  requireValue(Array.isArray(path)&&path.length>=4&&path.length<10000,'invalid polygon')
  requireValue(path.every(p=>Array.isArray(p)&&p.length>=2&&p.slice(0,2).every(Number.isFinite)),'non-finite coordinate')
  requireValue(length(path[0],path.at(-1))<1e-4,'open polygon')
  const p=path.slice(0,-1).filter((q,i)=>length(q,path[i+1])>1e-5)
  requireValue(p.length>=3&&abs(pairs(p).reduce((s,[a,b])=>s+cross(a,b),0))>.1,'degenerate polygon')
  return p
}
function frame(spec,features){
  const read=id=>{
    const g=features.get(id)?.geometry
    requireValue(g?.type==='Polygon'&&g.coordinates.length,'expected local polygon '+id)
    return g.coordinates.map(readRing)
  }
  const [rawPitch]=read(spec.pitch)
  const [a,b]=pairs(rawPitch).sort((p,q)=>length(...q)-length(...p))[0]
  const [u,v]=sub(b,a).map(x=>x/length(a,b))
  const local=([x,y])=>[x*v-y*u,x*u+y*v]
  const world=([x,y,z])=>[x*v+y*u,z,x*u-y*v]
  const project=id=>read(id).map(loop=>loop.map(local))
  const parts=spec.parts.map(id=>{
    const [outer,...holes]=project(id)
    return {id,outer,holes,box:bounds(outer)}
  })
  const outer=parts.map(p=>p.outer),holes=parts.flatMap(p=>p.holes)
  const pitch=bounds(rawPitch.map(local)),track=project(spec.track),stadium=parts.find(p=>p.id===spec.id)
  const aperture=stadium.holes.find(loop=>inside(pitch.c,loop))
  requireValue(aperture&&track.length===2&&track.every(loop=>inside(pitch.c,loop)),'expected roof opening and track around pitch')
  // Dissolve boundaries shared between adjacent OSM relations before building the distance field.
  const edges=new Map()
  for(const loop of outer)for(const edge of pairs(loop)){
    const key=edge.map(p=>p.map(x=>Math.round(1000*x)).join(',')).sort().join('/')
    if(edges.has(key))edges.delete(key)
    else edges.set(key,edge)
  }
  const exterior=[...edges.values()],box=bounds(outer.flat())
  return {parts,outer,holes,exterior,pitch,track,aperture,box,world,stadium}
}
function writer(T,world){
  const group=new T.Group(),materials=new Map()
  const material=(name,metalness,roughness,emissive=0,power=0)=>{
    const entry={xyz:[],rgb:[],idx:[],metalness,roughness,emissive,power}
    materials.set(name,entry)
    return entry
  }
  const alloy=material('aluminium',.49,.21),reveal=material('soffit',.12,.58)
  const ceramic=material('roof panels',.23,.46),glass=material('curtain wall',.5,.19)
  const lit=material('concourse light',.17,.29,0xffc383,.72)
  const concrete=material('terraces',.04,.82),paint=material('field',.01,.84)
  // All planar faces are ordered counterclockwise looking down at the pitch.
  function face(mat,col,...points){
    const idx=mat.xyz.length/3
    for(const p of points){
      mat.xyz.push(...world(p))
      mat.rgb.push(...col)
    }
    for(let i=1;i+1<points.length;i++)mat.idx.push(idx,idx+i,idx+i+1)
  }
  function post(a,b,r,col,n=5){
    const axis=new T.Vector3(...b).sub(new T.Vector3(...a)).normalize()
    const tangent=new T.Vector3(abs(axis.z)>.97?1:0,0,abs(axis.z)>.97?0:1).cross(axis).normalize()
    const normal=new T.Vector3().crossVectors(axis,tangent)
    const offsets=ring(n,t=>tangent.clone().multiplyScalar(r*cos(t)).addScaledVector(normal,r*sin(t)).toArray())
    for(const [p,q] of pairs(offsets)){
      const add=(x,d)=>x.map((v,i)=>v+d[i])
      face(alloy,col,add(a,p),add(a,q),add(b,q),add(b,p))
    }
  }
  function finish(){
    let triangles=0
    for(const [name,m] of materials){
      if(!m.idx.length)continue
      const g=new T.BufferGeometry()
      g.setAttribute('position',new T.Float32BufferAttribute(m.xyz,3))
      g.setAttribute('color',new T.Uint8BufferAttribute(m.rgb,3,true))
      g.setIndex(m.idx)
      g.computeVertexNormals()
      const {metalness,roughness,emissive,power}=m
      const mesh=new T.Mesh(g,new T.MeshStandardMaterial({vertexColors:true,metalness,roughness,emissive,emissiveIntensity:power,side:T.DoubleSide}))
      mesh.name='shell / '+name
      if(m===alloy)mesh.userData.frame=true
      group.add(mesh)
      triangles+=m.idx.length/3
    }
    return {group,triangles}
  }
  return {alloy,reveal,ceramic,glass,concrete,paint,lit,face,post,finish}
}


// Apparent cap widths are measured relative to the mapped main opening in the same photo.
function cover(spec,f){
  const {photo,cellEdge,eave,rise}=spec,ref=bounds(f.aperture)
  const caps=(photo?.caps??[]).map(cap=>{
    const b=f.parts.find(p=>p.id===cap.id)?.box
    requireValue(b&&photo.opening?.length===2&&cap.diameter?.length===2,'missing cap control')
    const scale=ref.w/abs(photo.opening[0]-photo.opening[1])
    const width=scale*abs(cap.diameter[1]-cap.diameter[0])
    requireValue(Number.isFinite(width)&&width>0&&Number.isFinite(cap.aspect)&&cap.aspect>0,'invalid cap control')
    const rx=min(width/2,b.w*.42),ry=min(rx*cap.aspect,b.h*.39)
    return {id:cap.id,c:b.c,rx,ry,uncertainty:scale*(photo.uncertaintyPx??0)}
  })
  const frames=(spec.frames??[]).map(def=>{
    const block=f.parts.find(p=>p.id===def.id)
    requireValue(block&&[def.width,def.length,def.depth].every(v=>Number.isFinite(v)&&v>0),'invalid ellipse frame')
    const {box:b}=block,rx=def.width/2,ry=def.length/2
    // Position the frame where its ellipse has the greatest minimum eave clearance.
    let c=b.c,best=-Infinity
    for(let i=-5;i<=5;i++)for(let j=-5;j<=5;j++){
      const p=[b.c[0]+i*b.w*.025,b.c[1]+j*b.h*.025]
      if(!inside(p,block.outer))continue
      const clear=min(...ring(32,t=>{
        const q=around(p,rx,ry,t)
        return f.outer.some(loop=>inside(q,loop))?dist(q,f.exterior):-1
      }))
      const score=clear-.08*length(p,b.c)
      if(score>best){best=score;c=p}
    }
    requireValue(best>0,'frame extends outside of shell '+def.id)
    const patch=caps.find(o=>o.id===def.id)
    if(patch){
      patch.c=c
      patch.rx=min(patch.rx,rx)
      patch.ry=min(patch.ry,ry)
    }
    return {id:def.id,c,rx,ry,depth:def.depth,clearance:best}
  })
  const holeEdges=f.holes.flatMap(pairs)
  function boundary(p){
    const d=dist(p,f.exterior),gap=dist(p,holeEdges)
    const signed=f.outer.some(loop=>inside(p,loop))?d:-d
    return min(signed,f.holes.some(loop=>inside(p,loop))?-gap:gap)
  }
  const bend=max(cellEdge,min(rise*.68,f.box.h*.12))
  // Smooth the distance field near the medial axis to avoid creasing across shared halls.
  const valleys=f.parts.filter(part=>part.holes.length&&part.id!==spec.id)
  function roof(p){
    const d=dist(p,f.exterior)
    const dt=d<cellEdge?d:mix([d],[ring(8,t=>dist(around(p,cellEdge,cellEdge,t),f.exterior)).reduce((a,b)=>a+b)/8],smooth(d/cellEdge-1))[0]
    const hollow=f.holes.length>1?exp(-((dist(p,holeEdges)/bend)**2))*.05:0
    const valley=valleys.reduce((s,part)=>s+.19*exp(-(((p[0]-part.box.c[0])/(.41*part.box.w))**2+((p[1]-part.box.c[1])/part.box.h)**2)),0)
    let shape=(1-exp(-dt/bend))*(1-hollow-valley)
    for(const o of frames){
      const r=hypot((p[0]-o.c[0])/o.rx,(p[1]-o.c[1])/o.ry)
      const influence=smooth((1.42-r)/.72)*smooth(d/(bend*.93))
      const crown=min(1,o.ry/max(...frames.map(a=>a.ry))*.38+.62)-.092*r*r
      shape+=influence*(crown-shape)
    }
    return eave+rise*shape
  }
  return {boundary,roof,caps,frames}
}
// One formed sheet with a radiused diamond punched in it. The control polygon follows
// the warped support edges. Tangent points and midpoint samples share a quadratic arc.
function piercedPanel(m,inner,c,reach,corner,z,col){
  const plate=inner.map(a=>move(a,a[2]-.035)),count=plate.length
  const rim=plate.map(a=>mix(c,a,reach))
  const arcs=rim.map((v,i)=>{
    const p=mix(v,rim[(i+count-1)%count],corner)
    const q=mix(v,rim[(i+1)%count],corner)
    return [p,mix(mix(p,v,.5),mix(q,v,.5),.5),q]
  })
  for(let i=0;i<count;i++){
    const j=(i+1)%count
    const [p,h,q]=arcs[i],r=arcs[j][0]
    m.face(m.ceramic,col,plate[i],plate[j],r,q)
    m.face(m.ceramic,col,plate[i],q,h)
    m.face(m.ceramic,col,plate[i],h,p)
    for(const [a,b] of [[p,h],[h,q],[q,r]]){
      m.face(m.reveal,tint(0x707677),a,b,move(b,b[2]-z),move(a,a[2]-z))
    }
  }
  return arcs.map(a=>a[1])
}
function skin(spec,f,cover,m,lod){
  const arch=spec.detail==='architectural'?spec.architecture:{}
  const detailed=spec.detail==='architectural'
  let punched=0,clearArea=0,totalArea=0
  const {openingWidthRatio=.58,porosityStart=.04,porosityEnd=.96,edgeRadius=.31,panelRelief=.075}=arch??{}
  if(detailed)requireValue(openingWidthRatio>0&&openingWidthRatio<1&&porosityEnd>porosityStart&&edgeRadius>.05&&edgeRadius<.5&&panelRelief>0&&panelRelief<.3,'invalid panel controls')
  const {cellEdge:edge,memberWidth:w,memberDepth:z}=spec
  const {box,exterior}=f,{boundary,roof,caps}=cover,{face,alloy,reveal,glass,ceramic}=m
  const dx=edge*.78,dy=sqrt(edge**2-dx**2)
  const inset=w*edge/(2*dx*dy)
  const wire=tint(0xdeebf0),rim=tint(0x596877),soffit=tint(0x38434f)
  let cells=0,open=0,cut=0,peak=0
  const samples=new Map()
  const sample=(i,j)=>{
    const key=i+','+j
    if(!samples.has(key)){
      const p=[box.l+dx*i,box.b+dy*j],d=boundary(p)
      samples.set(key,{p,d,q:d>=0?move(p,roof(p)):null})
    }
    return samples.get(key)
  }
  // All adjacent cells share edge intersections. Linear root refinement is only done at trims.
  function clip(a,b){
    if(a.d<0)[a,b]=[b,a]
    let l=a.p,h=b.p
    for(let i=0;i<10;i++){
      const p=mix(l,h,.5)
      if(boundary(p)<0)h=p
      else l=p
    }
    return move(l,roof(l))
  }
  for(let i=0;i<=1+box.w/dx;i++)for(let j=i%2;j<=1+box.h/dy;j+=2){
    const corners=[sample(i+1,j),sample(i,j+1),sample(i-1,j),sample(i,j-1)]
    const points=[]
    for(const [a,b] of pairs(corners)){
      if(a.q)points.push(a.q)
      if((a.d<0)!==(b.d<0))points.push(clip(a,b))
    }
    const p=points.filter((a,i)=>length(a,points[(i+1)%points.length])>.02)
    if(p.length<3)continue
    const area=pairs(p).reduce((s,[a,b])=>s+cross(a,b),0)/2
    if(area<.025)continue
    const c=[0,1,2].map(k=>p.reduce((s,a)=>s+a[k],0)/p.length)
    const d=dist(c,exterior),edgeBand=min(spec.rise*.53,box.h*.114)
    const noise=.5+.25*sin(i*71.131+j*22.063)+.25*cos(i*32.021-j*77.2)
    const infill=smooth((d-edgeBand*.6)/(edgeBand*.89))>=noise||caps.some(o=>hypot((c[0]-o.c[0])/o.rx,(c[1]-o.c[1])/o.ry)<1)
    const cap=caps.find(o=>((c[0]-o.c[0])/o.rx)**2+((c[1]-o.c[1])/o.ry)**2<1)
    // Keep the LOD0 sampling grid, clipping roots, and elevation function.
    // A coarser pitch changes the roof itself and can seal a mapped opening.
    if(lod){
      cells++
      if(corners.some(a=>!a.q))cut++
      peak=max(peak,...p.map(q=>q[2]))
      const color=tint(cap?0x85a5b6:0xc2c9cb,.84+noise*.16)
      const mat=cap?glass:ceramic
      if(lod===2){
        face(mat,color,...p)
        continue
      }
      const height=(c[2]-spec.eave)/spec.rise
      const grade=smooth((height-porosityStart)/(porosityEnd-porosityStart))
      const reach=detailed?min(.94,openingWidthRatio)*(1-grade**2):infill?0:1-inset
      const aperture=!cap&&reach>.075&&area>2*dx*dy*.17
      const inner=p.map(a=>mix(a,c,aperture?1-reach:inset))
      for(let k=0;k<p.length;k++){
        const r=(k+1)%p.length
        face(alloy,wire,p[k],p[r],inner[r],inner[k])
      }
      if(aperture)open++
      else face(mat,color,...inner)
      continue
    }
    const scale=min(.78,inset*sqrt(2*dx*dy/area))
    const bevel=p.map(a=>mix(a,c,scale*.79))
    const inner=p.map(a=>mix(a,c,scale)).map(a=>move(a,a[2]-.045))
    const lower=inner.map(a=>move(a,a[2]-z))
    peak=max(peak,...p.map(q=>q[2]))
    cells++
    if(corners.some(a=>!a.q))cut++
    for(let k=0;k<p.length;k++){
      const r=(k+1)%p.length
      face(alloy,wire,p[k],p[r],bevel[r],bevel[k])
      face(alloy,tint(0xf4f6f3),bevel[k],bevel[r],inner[r],inner[k])
      face(alloy,rim,inner[k],inner[r],lower[r],lower[k])
      face(reveal,soffit,lower[k],lower[r],move(p[r],p[r][2]-z),move(p[k],p[k][2]-z))
    }
    if(!detailed&&!infill){open++;continue}
    if(detailed){
      totalArea+=area
      const height=(c[2]-spec.eave)/spec.rise
      // A continuous opening schedule replaces the scattered omissions of whole diamonds.
      const grade=smooth((height-porosityStart)/(porosityEnd-porosityStart))
      const radius=min(.975,openingWidthRatio/(1-inset)/(1-edgeRadius*.5))
      const depth=1-smooth(dist(c,pairs(f.aperture))/(edge*2.1))
      const reach=radius*(1-grade**2)*(1-.65*depth)
      const expose=reach>.073&&!cap&&area>2*dx*dy*.17
      const bright=.95+.045*noise+.048*sin(i*.46+j*.85)
      if(expose){
        const arc=piercedPanel(m,inner,c,reach,edgeRadius,z*.74,tint(0xd6d9d7,bright))
        const areaOpen=pairs(arc).reduce((s,[a,b])=>s+cross(a,b),0)*.5
        clearArea+=areaOpen
        punched++
        open++
      }else{
        const deck=inner.map(a=>move(a,a[2]-.037))
        const boss=move(c,c[2]+panelRelief*(cap?1.12:.7))
        for(const [k,[a,b]] of pairs(deck).entries()){
          const mat=cap?glass:ceramic,color=cap?0x91aab7:0xced2d1
          const v=mix(a,b,.022)
          face(mat,tint(color,bright*(.98+.02*cos(k*1.55))),v,b,boss)
          face(alloy,cap?wire:tint(0x7f8381),a,v,boss)
        }
      }
      continue
    }
    if(cap){
      // Four shallow facets per skylight catch the environment from distinct directions.
      const hub=move(c,c[2]+.07),deck=inner.map(a=>move(a,a[2]-.16))
      for(const [a,b] of pairs(deck)){
        face(glass,tint(0x82a4b6,.85+noise*.25),mix(a,b,.035),b,hub)
        face(alloy,wire,a,mix(a,b,.035),hub)
      }
    }else face(ceramic,tint(0xb0bac1,.88+noise*.18),...inner.map(a=>move(a,a[2]-.13)))
  }
  // Deep reveal rings and an underside light band at each mapped aperture.
  for(const loop of f.holes)for(const [a,b] of pairs(loop)){
    const n=Math.ceil(length(a,b)/edge)
    for(let i=0;i<n;i++){
      const p=mix(a,b,i/n),q=mix(a,b,(i+1)/n),hp=roof(p),hq=roof(q)
      if(lod){
        // The reveal follows each supplied ring, even at the far tier.
        face(reveal,soffit,move(p,hp),move(q,hq),move(q,hq-z*3),move(p,hp-z*3))
        if(lod===1)m.post(move(p,hp),move(q,hq),w*1.33,wire,3)
        continue
      }
      m.post(move(p,hp),move(q,hq),w*1.33,wire)
      m.post(move(p,hp-z*3),move(q,hq-z*3),w*.63,wire)
      face(reveal,soffit,move(p,hp),move(q,hq),move(q,hq-z*3),move(p,hp-z*3))
      if(detailed&&loop===f.aperture){
        // Layered truss, maintenance catwalk and individual inward-facing luminaires.
        const toward=(a,h,s)=>move(mix(a,f.pitch.c,s/length(a,f.pitch.c)),h)
        m.post(toward(p,hp-z*3,.72),toward(q,hq-z*3,.72),.14,wire,4)
        m.post(toward(p,hp-z*3,.72),toward(q,hq,-.16),.105,rim,4)
        face(alloy,rim,toward(p,hp-z*3,-.3),toward(q,hq-z*3,-.3),toward(q,hq-z*3,.7),toward(p,hp-z*3,.7))
        for(let j=0;j<3;j++){
          const a=mix(move(p,hp),move(q,hq),(j+.11)/3),b=mix(move(p,hp),move(q,hq),(j+.89)/3)
          face(m.lit,wire,toward(a,a[2]-1.85,.65),toward(b,b[2]-1.85,.65),toward(b,b[2]-1.24,.75),toward(a,a[2]-1.24,.75))
        }
      }
      if(!detailed&&i%2===0)face(m.lit,tint(0xffe7c4),move(p,hp-z*2.85),move(q,hq-z*2.85),move(q,hq-z*2.5),move(p,hp-z*2.5))
    }
  }
  if(lod)return {cells,open,cut,peak}
  for(const o of caps){
    if(cover.frames.some(q=>q.id===o.id&&abs(q.rx-o.rx)<1.2))continue
    const loop=ring(96,t=>around(o.c,o.rx,o.ry,t))
    for(const [a,b] of pairs(loop))m.post(move(a,roof(a)+.2),move(b,roof(b)+.2),w*.97,wire)
  }
  // Closed halls are spanned by a second, lowered ellipse with V supports.
  for(const o of cover.frames){
    const profile=ring(96,t=>around(o.c,o.rx,o.ry,t))
    for(const [i,[a,b]] of pairs(profile).entries()){
      const ha=roof(a),hb=roof(b),ap=move(a,ha-o.depth),bp=move(b,hb-o.depth)
      m.post(move(a,ha+.12),move(b,hb+.12),w*.9,wire)
      m.post(ap,bp,w*.86,rim)
      m.post(i%2?ap:bp,i%2?move(b,hb):move(a,ha),w*.45,wire,4)
      face(glass,tint(0x193348,.85+.15*sin(i)),move(a,spec.eave),move(b,spec.eave),bp,ap)
      if(i%8===0){
        const floor=move(mix(o.c,a,.91),spec.eave)
        for(const j of [-3,3]){
          const next=profile[(i+j+profile.length)%profile.length]
          m.post(floor,move(next,roof(next)-o.depth),.45,wire,6)
        }
      }
    }
  }
  // Basket lattice beneath the smaller atrium opening.
  for(const hole of f.holes.filter(h=>h!==f.aperture)){
    const {c,w,h}=bounds(hole),n=max(16,2*Math.round(PI*(w+h)/(2*edge)))
    const course=k=>ring(n,t=>{
      const r=.43+.57*(k/12)**2
      const xy=around(c,w*r/2,h*r/2,t+(k%2)*PI/n)
      return move(xy,spec.eave+(roof(xy)-spec.eave)*k/12)
    })
    let lower=course(0)
    for(let k=1;k<=12;k++){
      const upper=course(k)
      for(let j=0;j<n;j++){
        m.post(lower[j],upper[j],.15,wire,4)
        m.post(lower[j],upper[(j+n+(k%2?-1:1))%n],.15,wire,4)
      }
      lower=upper
    }
  }
  const result={cells,open,cut,peak}
  if(detailed)Object.assign(result,{punched,clearAreaLowerBound:clearArea,netPorosityLowerBound:clearArea/totalArea})
  return result
}


// Generate a continuous running track, pitch stripes and two tiers of radial stepped seating.
function bowl(f,cover,m,spec,lod){
  const detail=spec.detail==='architectural',cfg=spec.architecture??{}
  const pitch=detail?(cfg.seatPitch??.535):.53,lanes=detail?(cfg.trackLanes??8):8
  requireValue(pitch>=.35&&pitch<1&&Number.isInteger(lanes)&&lanes>0&&lanes<=12,'invalid seat or lane pitch')
  const {face,paint,concrete,glass,alloy,lit}=m
  const {w,h,c}=f.pitch,white=tint(0xe3dfcb),green=tint(0x184515),seam=tint(0x364452)
  const track=f.track.map(pairs),opening=pairs(f.aperture),outer=pairs(f.stadium.outer)
  const sections=160,rows=detail?(cfg.seatRows??25):30
  requireValue(Number.isInteger(rows)&&rows>=10&&rows<=50,'invalid row count')
  const data=ring(sections,(t,i)=>{
    const dir=[cos(t),sin(t)]
    const [r,s]=track.map(loop=>radius(c,dir,loop)),a=radius(c,dir,opening),b=radius(c,dir,outer)
    const lo=r+1.9,hi=min(b-7,max(a+4,lo+22))
    requireValue(r>s&&hi>lo,'track rings out of order or insufficient space for the stands')
    const at=(rad,elev)=>move(around(c,rad,rad,t),elev)
    return {s,r,lo,hi,at,i,b}
  })
  // The track includes a straight sprint chute. Smooth only the seating radii outside it.
  const smoothRadius=(index,key)=>[1,3,5,7,5,3,1].reduce((sum,w,j)=>sum+w*data[(index-3+j+sections)%sections][key],0)/25
  const tiers=data.map(({at,i,r,b})=>{
    const lo=max(r+.7,smoothRadius(i,'lo')),hi=min(b-6,smoothRadius(i,'hi'))
    const limit=detail?cover.roof(at(min(b-3,hi+6.2),0))-3.5:Infinity
    const tier=min((hi-lo)*.59,cover.roof(at(hi,0))-4,limit)
    return {lo,hi,seat:(j,k=j)=>at(lo+(hi-lo)*j/rows,1+tier*k/rows),canopy:min(b-3,hi+6.2)}
  })
  tiers.forEach((p,i)=>Object.assign(data[i],p))
  let backs=0
  // Use the original seats to calculate the slope. Coarsen only after
  // evaluating the mapped intersections and the radial smoothing kernel.
  const stride=[1,2,4][lod],drawn=data.filter((_,i)=>i%stride===0)
  for(const [a,b] of pairs(drawn)){
    const {s,r,at,seat,i}=a
    face(paint,detail?tint(0x2860a9):green,move(c,.3),at(s,.3),b.at(b.s,.3))
    face(paint,tint(detail?0x103e88:0x0e305f),at(s,.32),at(r,.32),b.at(b.r,.32),b.at(b.s,.32))
    face(concrete,seam,at(r,.3),at(a.lo,.3),b.at(b.lo,.3),b.at(b.r,.3))
    if(lod){
      face(concrete,seam,at(a.lo,.25),b.at(b.lo,.25),b.seat(0),seat(0))
      const bands=lod===1?8:2
      for(let j=0;j<bands;j++){
        const s=rows*j/bands,t=rows*(j+1)/bands
        const col=tint(j<bands*.5?0x39917c:0x1e786a,.85+.15*cos(j+.23*i))
        face(concrete,col,seat(s),seat(t),b.seat(t),b.seat(s))
      }
      const p=seat(rows),q=b.seat(rows)
      face(glass,tint(0x22333f),move(p,.32),move(q,.32),q,p)
      continue
    }
    for(let j=0;j<=lanes;j++){
      const x=s+(r-s)*j/lanes,y=b.s+(b.r-b.s)*j/lanes
      if(detail&&i%20===0&&j<lanes){
        face(paint,white,at(x,.405),at(x+(r-s)/lanes,.405),mix(at(x+(r-s)/lanes,.405),b.at(y+(b.r-b.s)/lanes,.405),.041),mix(at(x,.405),b.at(y,.405),.041))
      }
      face(paint,white,at(x-.06,.37),at(x+.06,.37),b.at(y+.06,.37),b.at(y-.06,.37))
    }
    face(concrete,seam,at(a.lo,.25),b.at(b.lo,.25),b.seat(0),seat(0))
    for(let j=0;j<rows;j++){
      const aisle=detail?i%8===0||j===11||j===12:i%8===0||j===14||j===15
      const tunnel=detail?(i%8<2&&j>=8&&j<12)||(i%16===7&&j>=rows-3):(i%8<2&&j>10&&j<15)||(i%16===7&&j>=26)
      const col=tunnel?tint(0x050c10):aisle?tint(0xb8b9a4):tint(j<15?0x39917c:0x1e786a,.82+.16*sin(i+j*.9))
      face(concrete,col,seat(j),seat(j+1,j),b.seat(j+1,j),b.seat(j))
      face(concrete,tunnel?col:seam,seat(j+1,j),b.seat(j+1,j),b.seat(j+1),seat(j+1))
      if(!tunnel&&!aisle){
        const base=seat(j+.77,j),end=b.seat(j+.77,j),count=max(1,Math.round(length(base,end)/pitch))
        for(let k=0;k<count;k++){
          const p=mix(base,end,(k+.09)/count),q=mix(base,end,(k+.91)/count)
          const shade=sin(k*26+i*88+j*.7)
          const c=detail?tint(j<12?0x19a995:0x138e84,.86+.12*shade):tint(j<15?0x4e9980:0x2a857b,.76+.22*shade)
          if(detail){
            const left=mix(seat(j+.20,j),b.seat(j+.20,j),(k+.09)/count)
            const right=mix(seat(j+.20,j),b.seat(j+.20,j),(k+.91)/count)
            face(concrete,c,move(left,left[2]+.13),move(p,p[2]+.13),move(q,q[2]+.13),move(right,right[2]+.13))
          }
          face(concrete,c,p,q,move(q,q[2]+.43),move(p,p[2]+.43))
          backs++
        }
      }
    }
    if(detail){
      for(const j of [0,Math.floor(rows/2)]){
        const p=seat(j),q=b.seat(j)
        m.post(move(p,p[2]+.81),move(q,q[2]+.81),.041,seam,4)
        m.post(p,move(p,p[2]+.81),.053,seam,4)
      }
    }
    const p=seat(rows),q=b.seat(rows)
    face(glass,tint(0x22333f,.85+.15*cos(i*.6)),move(p,.32),move(q,.32),q,p)
    face(i%5===0?lit:alloy,white,p,q,move(q,q[2]+.6),move(p,p[2]+.6))
    const gallery=(section,e)=>section.at(section.canopy,e)
    const u=gallery(a,p[2]),v=gallery(b,q[2])
    const topA=min(u[2]+7.4,cover.roof(u)-1),topB=min(v[2]+7.4,cover.roof(v)-1)
    face(concrete,seam,p,u,v,q)
    face(glass,tint(0x233947,.85+.14*cos(i/4)),u,v,move(v,topB),move(u,topA))
    if(i%2===0)m.post(u,move(u,topA),.18,white,4)
    for(const gap of [0,3,7])m.post(move(u,topA-gap),move(v,topB-gap),.13,seam,4)
    if(topA>u[2]+3&&topB>v[2]+3){
      face(i%8<2?lit:alloy,tint(0x94948c),at(a.canopy-.12,topA-3.1),b.at(b.canopy-.12,topB-3.1),b.at(b.canopy-.12,topB-2.7),at(a.canopy-.12,topA-2.7))
    }
  }
  const rect=(x,y,u,v,z,col=white)=>face(paint,col,[x,y,z],[u,y,z],[u,v,z],[x,v,z])
  const W=w*.49,H=h*.47,[x,y]=c
  for(let j=0;j<18;j++)rect(x-W,y-H+2*H*j/18,x+W,y-H+2*H*(j+1)/18,.38,tint(j%2?0x29591c:0x347624))
  if(lod)return {seatBands:lod===1?8:2,sections:drawn.length,backs}
  function stripe(x0,y0,x1,y1){rect(x0-.095,y0-.095,x1+.095,y1+.095,.42)}
  stripe(x-W,y,x+W,y)
  const R=W*.27
  for(const [a,b] of pairs(ring(48,t=>t)))face(paint,white,move(around(c,R,R,a),.43),move(around(c,R+.21,R+.21,a),.43),move(around(c,R+.21,R+.21,b),.43),move(around(c,R,R,b),.43))
  for(const k of [-1,1]){
    stripe(x+k*W,y-H,x+k*W,y+H)
    stripe(x-W,y+k*H,x+W,y+k*H)
    for(const [rw,rh] of [[.59,.31],[.27,.1]]){
      const a=y+k*H,b=y+k*H*(1-rh)
      stripe(x-W*rw,b,x+W*rw,b)
      for(const l of [-1,1])stripe(x+l*W*rw,min(a,b),x+l*W*rw,max(a,b))
    }
  }
  if(detail){
    const extent=bounds(f.aperture)
    for(const side of [-1,1]){
      const gate=H*side,halfGoal=W*.107
      for(const k of [-1,1])m.post([x+halfGoal*k,y+gate,.42],[x+halfGoal*k,y+gate,2.86],.065,white)
      m.post([x-halfGoal,y+gate,2.86],[x+halfGoal,y+gate,2.86],.065,white)
      for(let i=0;i<=10;i++){
        const b=x+halfGoal*(-1+i/5)
        m.post([b,y+gate,2.86],[b,y+gate+side*1.8,.45],.019,white,3)
      }
      const pt=[x,side>0?extent.t:extent.b],sw=min(extent.w,extent.h)*(cfg.screenSpan??.127)
      const top=cover.roof(pt)-2.6,sh=sw*.335
      const panel=(u,z)=>[x+u,pt[1]-side*.32,top+z]
      face(paint,tint(0x020709),panel(-sw/2,-sh),panel(sw/2,-sh),panel(sw/2,0),panel(-sw/2,0))
      for(const z of [-sh,0])m.post(panel(-sw/2,z),panel(sw/2,z),.19,seam)
      for(const k of [-1,1])m.post(panel(sw*k*.5,-sh),panel(sw*k*.5,2.6),.18,seam)
    }
  }
  return {rows,sections,backs}
}
// A glazed enclosure is recessed from the open lattice. Cluster light by bay, then vary each panel.
function support(spec,f,cover,m,lod){
  const {face,alloy,glass,lit,post,concrete}=m,white=tint(0xc5c2bc),grey=tint(0x556574)
  const {eave,cellEdge:edge}=spec
  const skirt=f.exterior.map(([a,b])=>({a,b,d:length(a,b)}))
  const total=skirt.reduce((s,E)=>s+E.d,0)
  const detail=spec.detail==='architectural',width=spec.architecture?.apron??4
  if(detail)requireValue(width>.5&&width<20,'invalid plaza width')
  const normals=new Map(),key=a=>a.map(v=>Math.round(v*1e3)).join(',')
  // Adjacent offsets agree at each convex or concave corner along the outer apron.
  if(detail)for(const {a,b,d} of skirt){
    const u=(b[0]-a[0])/d,v=(b[1]-a[1])/d
    const sign=f.outer.some(poly=>inside([a[0]+u*d/2-v*.1,a[1]+v*d/2+u*.1],poly))?1:-1
    for(const p of [a,b]){
      const k=key(p),[x,y]=normals.get(k)??[0,0]
      normals.set(k,[x+v*sign,y-u*sign])
    }
  }
  let run=0,columns=0
  for(const {a,b,d} of skirt){
    const u=(b[0]-a[0])/d,v=(b[1]-a[1])/d
    const dir=f.outer.some(poly=>inside([a[0]+u*d/2-v*.1,a[1]+v*d/2+u*.1],poly))?1:-1
    const at=(t,k,h=0)=>[a[0]+u*t-v*k*dir,a[1]+v*t+u*k*dir,h]
    const n=lod===2?1:Math.ceil(d/edge)
    for(let i=0;i<n;i++){
      const l=d*i/n,r=d*(i+1)/n,p=at(l,0),q=at(r,0)
      if(detail){
        const out=(x,k,h)=>{
          const [nx,ny]=mix(normals.get(key(a)),normals.get(key(b)),x/d)
          const norm=max(1,hypot(nx,ny)),p=at(x,0,h)
          return [p[0]+nx/norm*k,p[1]+ny/norm*k,p[2]]
        }
        // Stone plinth, shadow gap, raised curb and glazed shop canopy.
        const strip=(mat,color,k,z,j,h)=>face(mat,tint(color),out(l,k,z),out(r,k,z),out(r,j,h),out(l,j,h))
        if(lod){
          strip(concrete,0x272b2d,.02,-.22,.02,.23)
          strip(concrete,0x676565,.02,.23,width,.19)
        }else{
          strip(concrete,0x272b2d,.02,-.22,.02,.51)
          strip(concrete,0x4e5154,.02,.51,.68,.51)
          strip(concrete,0x20252b,.68,.51,.68,.33)
          strip(concrete,0x3c4244,.68,.33,1.27,.33)
          strip(concrete,0x2c3032,1.27,.33,1.27,.21)
          strip(concrete,0x676565,1.27,.21,width-.24,.19)
          strip(concrete,0x303538,width-.24,.19,width-.18,.19)
          strip(concrete,0xaaa9a2,width-.18,.19,width,.19)
          strip(concrete,0x616265,width,.19,width,-.15)
          strip(glass,0x364950,.05,eave*.77,1.34,eave*.75)
          strip(alloy,0x889098,1.34,eave*.75,1.34,eave*.72)
          post(out(l,.22,.51),out(l,.22,eave*.8),.12,grey,4)
          post(out(l,.22,eave*.62),out(l,1.3,eave*.75),.058,grey,4)
        }
      }
      if(lod){
        const panel=lod===1&&i%7===2?lit:glass
        face(panel,tint(0x31475c,.85+.14*sin(i+run)),p,q,at(r,0,eave),at(l,0,eave))
        if(lod===1)face(alloy,white,at(l,-.02,eave*.86),at(r,-.02,eave*.86),at(r,-.02,eave),at(l,-.02,eave))
        continue
      }
      face(concrete,grey,p,q,at(r,0,eave*.88),at(l,0,eave*.88))
      face(alloy,white,at(l,0,eave*.88),at(r,0,eave*.88),at(r,0,eave),at(l,0,eave))
      face(concrete,tint(0x4b5257),at(l,0,eave-.1),at(r,0,eave-.1),at(r,edge*5,eave-.1),at(l,edge*5,eave-.1))
      for(let s=0;s<3;s++){
        const u=l+(r-l)*s/3+.055,v=l+(r-l)*(s+1)/3-.055
        const material=(detail?sin(i*.47+run*.24)>.92&&s!==0:i%5===0&&s===2)?lit:glass
        face(material,tint(0x132530,1+.2*sin(i+s)),at(u,-.09,.2),at(v,-.09,.2),at(v,-.09,eave*.75),at(u,-.09,eave*.75))
        face(alloy,grey,at(u,-.12,eave*.5),at(v,-.12,eave*.5),at(v,-.12,eave*.54),at(u,-.12,eave*.54))
      }
      const depth=edge*2.7
      const left=at(l,depth),right=at(r,depth)
      if(cover.boundary(left)<.1||cover.boundary(right)<.1)continue
      const high=min(cover.roof(left),cover.roof(right))-.8
      const levels=max(1,Math.floor((high-eave)/3.9))
      for(let j=0;j<levels;j++){
        const lo=eave+j*(high-eave)/levels,hi=eave+(j+1)*(high-eave)/levels
        const hot=sin(Math.floor(run/10)+Math.floor(i/3)*2.8+j*3.2)>(detail?.86:.64)
        face(hot?lit:glass,hot?tint(0x97663d):tint(0x233748,1+.32*sin(j+i*.7)),move(left,lo),move(right,lo),move(right,hi-.2),move(left,hi-.2))
        face(alloy,grey,move(left,hi-.2),move(right,hi-.2),move(right,hi),move(left,hi))
      }
      post(move(left,eave),move(left,high),.1,white,4)
    }
    while(lod===0&&(columns+.5)*total/spec.branches<run+d){
      const t=(columns+.5)*total/spec.branches-run
      const base=at(t,edge),fork=move(base,eave+edge*.73)
      post(base,fork,.55,white,8)
      for(const side of [-1,1])for(const k of [1.3,2.6]){
        const p=at(t+side*edge,k*edge)
        if(cover.boundary(p)>.5)post(fork,move(p,cover.roof(p)-.3),.24,white,6)
      }
      columns++
    }
    run+=d
  }
  return columns
}
export function shell(T,spec,features,lod=0){
  requireValue(spec?.kind==='shell'&&Array.isArray(spec.parts)&&spec.parts.includes(spec.id)&&new Set(spec.parts).size===spec.parts.length,'provide unique parts including the main stadium')
  requireValue(features instanceof Map,'expected local feature map')
  for(const key of ['eave','rise','memberWidth','memberDepth','cellEdge','branches'])requireValue(Number.isFinite(spec[key])&&spec[key]>0,'invalid '+key)
  requireValue(spec.memberWidth<spec.cellEdge/2&&spec.memberDepth<spec.eave&&Number.isInteger(spec.branches)&&spec.branches<=500,'invalid framing dimensions')
  const f=frame(spec,features)
  requireValue(f.box.w*f.box.h/spec.cellEdge**2<50000,'cell budget exceeded')
  const model=cover(spec,f),m=writer(T,f.world)
  const surface=skin(spec,f,model,m,lod),stands=bowl(f,model,m,spec,lod),columns=support(spec,f,model,m,lod)
  const {group,triangles}=m.finish()
  group.name='shell / '+spec.id
  const span=[f.box.w,f.box.h],aperture=bounds(f.aperture),opening=[aperture.w,aperture.h]
  const atrium=f.holes.find(p=>p!==f.aperture)
  const atriumDiameter=atrium?(bounds(atrium).w+bounds(atrium).h)/2:null
  const verification={}
  for(const [key,observed] of Object.entries({span,opening,atriumDiameter})){
    const source=spec.checks?.[key]
    if(source==null||observed==null)continue
    const actual=[observed].flat(),expected=[source].flat()
    requireValue(expected.length===actual.length&&expected.every(x=>Number.isFinite(x)&&x>0),'invalid check '+key)
    verification[key]={observed,reference:source,errorMetres:actual.map((x,i)=>x-expected[i])}
  }
  const metrics={triangles,meshes:group.children.length,span,opening,verification,holes:f.holes.length,
    contours:f.exterior.length,columns,...surface,...stands,caps:model.caps.map(o=>({id:o.id,width:o.rx*2,depth:o.ry*2,widthSensitivity:o.uncertainty}))}
  if(!lod&&spec.detail==='architectural'&&spec.architecture?.licensedCapacity)metrics.capacityDelta=stands.backs-spec.architecture.licensedCapacity
  metrics.photo=spec.photo?{source:spec.photo.source,holdout:spec.photo.holdout,role:spec.detail==='architectural'?'relative panel and patch widths, qualitative interior and exterior':'visible patch width ratios only',reprojection:null}:null
  return {group,replace:spec.parts.slice(),metrics}
}
