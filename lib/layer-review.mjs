// Synchronous CPU checks. Freeze a static scene and update matrixWorld first.
// All distances and reported positions are in the caller's common world frame.
// Never infer a missing observation from a neighbouring layer.
const finite=Number.isFinite
const index=i=>Number.isSafeInteger(i)&&i>=0
const name=s=>typeof s==='string'&&!!s.trim()
const list=v=>Array.isArray(v)||ArrayBuffer.isView(v)
const vec=(p,n=3)=>list(p)&&p.length===n&&Array.from(p).every(finite)
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]]
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2]
const cross=([a,b,c],[x,y,z])=>[b*z-c*y,c*x-a*z,a*y-b*x]
const norm=p=>Math.hypot(...p)
const mix=(a,b,t)=>a.map((x,i)=>x*(1-t)+b[i]*t)
const unit=p=>{const d=norm(p);return d&&finite(d)?p.map(x=>x/d):null}
const objectId=(o,fallback)=>name(o?.name)?o.name:name(o?.id)?o.id:index(o?.id)?String(o.id):fallback

class InvalidSample extends Error{
  constructor(rule,context){super(rule);this.context=context}
}
function requireSample(condition,rule,context){
  if(!condition)throw new InvalidSample(rule,context)
}
function audit(layer,metrics){
  const failures=[],uncovered=[]
  const fail=(object,rule,details={})=>{
    metrics.issues++
    // Preserve a bounded set of examples even for a damaged city-scale input.
    if(failures.length<32)failures.push({layer,object,rule,position:null,...details})
  }
  const missing=(key,object=key)=>{
    if(!uncovered.includes(key))uncovered.push(key)
    fail(object,'missingEvidence',{channel:key})
  }
  function inspect(object,fn){
    try{return fn()}catch(error){
      if(!(error instanceof InvalidSample))throw error
      fail(object,error.message,error.context)
    }
  }
  function finish(){
    if(!metrics.samples&&!metrics.issues)missing('samples')
    return {ok:!metrics.issues,layer,metrics,firstFailure:failures[0]??null,failures,uncovered}
  }
  metrics.samples=metrics.issues=0
  if(!name(layer)){layer=null;missing('layer')}
  return {fail,missing,inspect,finish}
}

// Three.js Matrix4 or column-major affine data. Normals use the inverse
// transpose, including the determinant sign under a reflected coordinate frame.
function transform(matrix){
  if(matrix===undefined)return {point:p=>Array.from(p),normal:p=>unit(Array.from(p))}
  const m=matrix?.elements??matrix
  requireSample(vec(m,16)&&!m[3]&&!m[7]&&!m[11]&&m[15]===1,'matrix')
  const x=[m[0],m[1],m[2]],y=[m[4],m[5],m[6]],z=[m[8],m[9],m[10]]
  const u=cross(y,z),v=cross(z,x),w=cross(x,y),det=dot(u,x)
  requireSample(finite(det)&&det!==0,'singularMatrix')
  return {
    point:([a,b,c])=>x.map((q,i)=>a*q+b*y[i]+c*z[i]+m[12+i]),
    normal:([a,b,c])=>unit(u.map((q,i)=>Math.sign(det)*(a*q+b*v[i]+c*w[i])))
  }
}

// Each side supplies a polyline with optional strictly increasing t in [0,1].
// Preserve every knot from both sides. For affine segments the maximum gap
// occurs at a knot. Interpolated normals can turn fastest away from a knot.
function edgeSide(side,which){
  const object=side?.object,points=side?.points
  const context={side:which,...(name(object)?{object}:{})}
  requireSample(name(object)&&Array.isArray(points)&&points.length>=2,'edgeEvidence',context)
  const t=side.t===undefined?Array.from(points,(_,i)=>i/(points.length-1)):side.t
  requireSample(vec(t,points.length)&&t[0]===0&&t.at(-1)===1&&t.every((v,i)=>!i||v>t[i-1]),
    'edgeParameter',context)
  const frame=transform(side.matrix)
  const normals=side.normals
  requireSample(normals===undefined?vec(side.normal):Array.isArray(normals)&&normals.length===points.length,
    'edgeNormals',context)
  const p=[],n=[]
  for(let i=0;i<t.length;i++){
    const here={...context,t:t[i]}
    requireSample(vec(points[i]),'edgePosition',here)
    const position=frame.point(points[i])
    requireSample(vec(position),'edgePosition',here)
    const raw=normals===undefined?side.normal:normals[i]
    const normal=vec(raw)&&frame.normal(raw)
    requireSample(normal,'edgeNormal',{...here,position})
    if(i){
      requireSample(norm(sub(position,p[i-1]))>0,'edgeLength',{...here,position})
      // Opposite adjacent normals collapse to zero halfway between samples.
      requireSample(dot(normal,n[i-1])> -1+1e-12,'edgeNormalFlip',
        {...context,t:(t[i-1]+t[i])/2,position:mix(p[i-1],position,.5)})
    }
    p.push(position);n.push(normal)
  }
  let j=1
  return {object,t,at(value){
    while(t[j]<value)j++
    const f=(value-t[j-1])/(t[j]-t[j-1])
    return {position:mix(p[j-1],p[j],f),normal:mix(n[j-1],n[j],f)}
  }}
}

// Isolate turning points by splitting a polynomial at the roots of its
// derivative. On each monotone interval a sign change brackets just one root.
function roots01(p){
  while(p.length&&p.at(-1)===0)p.pop()
  if(p.length<2)return []
  const split=[0,...roots01(p.slice(1).map((c,i)=>c*(i+1))),1]
  const value=t=>p.reduceRight((v,c)=>v*t+c,0),roots=[]
  for(let i=1;i<split.length;i++){
    let lo=split[i-1],hi=split[i]
    const left=Math.sign(value(lo)),right=Math.sign(value(hi))
    if(!left&&lo>0)roots.push(lo)
    if(left*right>=0)continue
    for(let j=0;j<50;j++){
      const mid=(lo+hi)/2
      if(Math.sign(value(mid))===left)lo=mid
      else hi=mid
    }
    roots.push((lo+hi)/2)
  }
  return roots
}
function normalTurns(a,b,c,d){
  // For two linear normal fields U and V, cos(angle) = C/sqrt(W),
  // C = U.V, W = (U.U)(V.V). Its stationary points solve
  // 2 C' W - C W' = 0, a polynomial of degree at most four.
  const u=sub(b,a),v=sub(d,c)
  const C=[dot(a,c),dot(a,v)+dot(u,c),dot(u,v)]
  const U=[dot(a,a),2*dot(a,u),dot(u,u)],V=[dot(c,c),2*dot(c,v),dot(v,v)]
  const W=Array(5).fill(0),p=Array(5).fill(0)
  for(let i=0;i<3;i++)for(let j=0;j<3;j++)W[i+j]+=U[i]*V[j]
  for(let i=0;i<3;i++)for(let j=0;j<5;j++)if(2*i!==j)p[i+j-1]+=(2*i-j)*C[i]*W[j]
  return roots01(p)
}
export function checkSharedEdges({layer,edges,gap=.003,angleDeg=5}={}){
  const metrics={edges:0,maxGap:0,maxAngleErrorDeg:0}
  const q=audit(layer,metrics)
  if(!Array.isArray(edges)||!edges.length)q.missing('edges')
  else for(const [i,edge] of edges.entries()){
    const id=name(edge?.id)?edge.id:'edge-'+i
    q.inspect(id,()=>{
      const limit=edge?.gap??gap,tol=edge?.angleDeg??angleDeg,expected=edge?.expectedAngleDeg??0
      requireSample(finite(limit)&&limit>=0&&[tol,expected].every(v=>finite(v)&&v>=0&&v<=180),'edgeLimits')
      const a=edgeSide(edge?.a,'a'),b=edgeSide(edge?.b,'b')
      const knots=[...new Set([...a.t,...b.t])].sort((x,y)=>x-y)
      const compare=t=>{
        const x=a.at(t),y=b.at(t)
        const distance=norm(sub(x.position,y.position))
        const angle=Math.atan2(norm(cross(x.normal,y.normal)),dot(x.normal,y.normal))*180/Math.PI
        const error=Math.abs(angle-expected)
        requireSample(finite(distance)&&finite(error),'edgeNumericRange',{t})
        metrics.samples++
        metrics.maxGap=Math.max(metrics.maxGap,distance)
        metrics.maxAngleErrorDeg=Math.max(metrics.maxAngleErrorDeg,error)
        if(distance>limit||error>tol+1e-10)q.fail(b.object,distance>limit?'edgeGap':'edgeAngle',
          {edge:id,other:a.object,position:y.position,otherPosition:x.position,t,
           distance,limit,angleDeg:angle,expectedAngleDeg:expected,toleranceDeg:tol})
      }
      compare(0)
      let leftA=a.at(0).normal,leftB=b.at(0).normal
      for(let j=1;j<knots.length;j++){
        const lo=knots[j-1],hi=knots[j],rightA=a.at(hi).normal,rightB=b.at(hi).normal
        // Every sample here lies in the same original span on each side.
        const fractions=[.5,...normalTurns(leftA,rightA,leftB,rightB)].sort((x,y)=>x-y)
        for(const t of new Set(fractions))compare(lo+(hi-lo)*t)
        compare(hi)
        leftA=rightA;leftB=rightB
      }
      metrics.edges++
    })
  }
  return q.finish()
}

// Compare the frozen replacement plan with actual object registrations in
// all three channels. Each channel needs a nonempty inventory, including
// unrelated live entries when a whole category was removed from a layer.
export function checkReplacements({layer,retired,current,meshes,collisions,probes}={}){
  const metrics={meshes:0,collisions:0,probes:0,stale:0,missingCurrent:0}
  const q=audit(layer,metrics)
  function ids(rows,key){
    const set=new Set()
    if(!Array.isArray(rows)||!rows.length)q.missing(key)
    else for(const id of rows){
      if(!name(id)||set.has(id))q.fail(key,'replacementId')
      else set.add(id)
    }
    return set
  }
  const old=ids(retired,'retired'),live=ids(current,'current'),present=new Set()
  for(const id of live)if(old.has(id))q.fail(id,'reusedId')
  for(const [channel,rows] of Object.entries({meshes,collisions,probes})){
    if(!Array.isArray(rows)||!rows.length){q.missing(channel);continue}
    for(const [i,row] of rows.entries()){
      const id=typeof row==='string'?row:row?.id,p=row?.position
      if(!name(id)||p!==undefined&&!vec(p)){q.fail(channel,'registration',{channel,index:i});continue}
      metrics.samples++;metrics[channel]++
      if(channel==='meshes')present.add(id)
      if(old.has(id)){
        metrics.stale++
        q.fail(id,'retiredRegistration',{channel,index:i,position:p===undefined?null:Array.from(p)})
      }
    }
  }
  for(const id of live)if(!present.has(id)){
    metrics.missingCurrent++
    q.fail(id,'missingCurrent',{channel:'meshes'})
  }
  return q.finish()
}

// BufferAttribute, InterleavedBufferAttribute or a flat array. Use the
// attribute getters where present so normalized integer inputs decode as Three
// would decode them. The index buffer is never a position buffer.
function attribute(attr,n,field){
  const array=attr?.array??attr,methods=['getX','getY','getZ'].slice(0,n)
  const getter=methods.every(k=>typeof attr?.[k]==='function')
  const count=attr?.count??array?.length/n
  requireSample((attr?.itemSize===undefined||attr.itemSize===n)&&index(count)&&count>0&&
    (getter||list(array)&&array.length===count*n),'attribute',{field})
  return {count,get:i=>getter?methods.map(k=>attr[k](i)):methods.map((_,k)=>array[i*n+k])}
}
function draws(g,material,total){
  const range=g.drawRange??{start:0,count:Infinity}
  const interval=r=>{
    requireSample(index(r?.start)&&(r.count===Infinity||index(r.count)),'drawRange')
    return [r.start,Math.min(total,r.start+r.count)]
  }
  const [first,last]=interval(range)
  requireSample(first<last,'emptyDraw')
  if(!Array.isArray(material))return [{start:first,end:last,material}]
  requireSample(Array.isArray(g.groups)&&g.groups.length,'missingGroups')
  const rows=[]
  for(const group of g.groups){
    const [from,to]=interval(group),start=Math.max(first,from),end=Math.min(last,to)
    if(end<=start)continue
    requireSample(index(group.materialIndex)&&group.materialIndex<material.length,
      'materialIndex',{offset:start})
    rows.push({start,end,material:material[group.materialIndex]})
  }
  rows.sort((a,b)=>a.start-b.start)
  let offset=first
  for(const r of rows){
    requireSample(r.start===offset,'groupCoverage',{offset})
    offset=r.end
  }
  requireSample(offset===last,'groupCoverage',{offset})
  return rows
}
const channels=['map','alphaMap','aoMap','lightMap','emissiveMap','roughnessMap','metalnessMap',
  'normalMap','bumpMap','displacementMap','specularMap']
function inspectMaterial(m,requireUV,context){
  requireSample(m&&typeof m==='object'&&!Array.isArray(m)&&Object.keys(m).length,'material',context)
  requireSample(m.visible!==false&&m.colorWrite!==false,'hiddenMaterial',context)
  if(m.opacity!==undefined)requireSample(finite(m.opacity)&&m.opacity>0&&m.opacity<=1,'opacity',context)
  for(const field of ['roughness','metalness','alphaTest','emissiveIntensity'])
    if(m[field]!==undefined)requireSample(finite(m[field]),'materialValue',{...context,field})
  for(const field of ['color','emissive']){
    const c=m[field]
    if(c!==undefined)requireSample(finite(c)||vec(c)||vec([c?.r,c?.g,c?.b]),'materialValue',{...context,field})
  }
  const required=new Set(requireUV?['uv']:[])
  for(const field of channels)if(m[field]){
    const channel=m[field].channel??0
    requireSample(index(channel),'textureChannel',{...context,field})
    required.add(channel?'uv'+channel:'uv')
  }
  return required
}

function scanMesh(mesh,{minArea,requireUV},onFace){
  const g=mesh?.geometry
  requireSample(g&&typeof g==='object','geometry')
  requireSample(!mesh.isInstancedMesh&&!mesh.isSkinnedMesh&&!mesh.isBatchedMesh&&
    !mesh.isLine&&!mesh.isPoints&&!mesh.morphTargetInfluences?.some(x=>x!==0),'unsupportedMesh')
  const frame=transform(mesh.matrixWorld??mesh.matrix)
  const get=key=>g.getAttribute?.(key)??g.attributes?.[key]
  const positions=attribute(get('position'),3,'position')
  const normal=get('normal')&&attribute(get('normal'),3,'normal')
  const ind=g.index??g.getIndex?.(),indices=ind==null?null:attribute(ind,1,'index')
  const total=indices?.count??positions.count,points=new Map()
  const at=offset=>{
    const vertex=indices?indices.get(offset)[0]:offset
    requireSample(index(vertex)&&vertex<positions.count,'index',{offset})
    if(!points.has(vertex)){
      const local=positions.get(vertex)
      requireSample(vec(local),'position',{offset,vertex})
      const position=frame.point(local)
      requireSample(vec(position),'position',{offset,vertex})
      if(normal)requireSample(vertex<normal.count&&vec(normal.get(vertex)),'normal',{vertex,position})
      points.set(vertex,position)
    }
    return {vertex,position:points.get(vertex)}
  }
  const ranges=draws(g,mesh.material,total)
  const origin=at(ranges[0].start).position
  const seen=new Set()
  for(let o=mesh;o;o=o.parent){
    requireSample(!seen.has(o),'parentCycle')
    seen.add(o)
    requireSample(o.visible!==false&&o.layers?.mask!==0,'hiddenMesh',{position:origin,hiddenBy:objectId(o,null)})
  }
  let triangles=0,uvTriangles=0
  for(const {start,end,material} of ranges){
    const context={position:at(start).position,offset:start}
    requireSample((end-start)%3===0,'partialTriangle',context)
    const required=inspectMaterial(material,requireUV,context)
    // Check supplied UVs for corruption even if this material is untextured.
    const fields=new Set([...required,...Object.keys(g.attributes??{}).filter(k=>/^uv\d*$/.test(k))])
    const maps=Array.from(fields,field=>{
      requireSample(get(field),'missingUV',{...context,field})
      return [field,attribute(get(field),2,field)]
    })
    for(let offset=start;offset<end;offset+=3){
      const rows=[at(offset),at(offset+1),at(offset+2)]
      const tri=rows.map(r=>r.position),[a,b,c]=tri
      const area=norm(cross(sub(b,a),sub(c,a)))*.5
      requireSample(finite(area)&&area>minArea,'degenerateFace',{position:a,offset})
      for(const [field,uv] of maps){
        const [u,v,w]=rows.map(({vertex,position})=>{
          const p=vertex<uv.count&&uv.get(vertex)
          requireSample(vec(p,2),'uv',{vertex,offset,position,field})
          return p
        })
        if(required.has(field)){
          const d=(v[0]-u[0])*(w[1]-u[1])-(v[1]-u[1])*(w[0]-u[0])
          requireSample(finite(d)&&d!==0,'collapsedUV',{position:a,offset,field})
        }
      }
      onFace?.(tri,offset)
      triangles++
      if(maps.length)uvTriangles++
    }
  }
  // BufferGeometry also scans unreferenced positions when building its
  // bounds. Corrupt padding poisons culling even when no draw uses it.
  if(points.size<positions.count)for(let vertex=0;vertex<positions.count;vertex++)if(!points.has(vertex)){
    const local=positions.get(vertex)
    requireSample(vec(local)&&vec(frame.point(local)),'position',{vertex,drawn:false})
  }
  return {vertices:points.size,triangles,draws:ranges.length,uvTriangles,indexed:!!indices}
}

export function checkLayerMeshes({layer,root,meshes,requireUV=false,minArea=1e-12}={}){
  const metrics={meshes:0,vertices:0,triangles:0,indexedMeshes:0,draws:0,uvTriangles:0}
  const q=audit(layer,metrics)
  if(typeof requireUV!=='boolean'||!finite(minArea)||minArea<0)q.fail('meshes','meshLimits')
  if(root!==undefined&&meshes!==undefined)q.fail('meshes','ambiguousSelection')
  if(root!==undefined){
    meshes=[]
    const seen=new Set()
    const visit=(node,hidden)=>{
      if(!node||seen.has(node)){q.fail('root','invalidTree');return}
      seen.add(node)
      if(node.isMesh||node.geometry){
        if(hidden)q.fail(objectId(node,'mesh-'+meshes.length),'hiddenMesh',{hiddenBy:hidden})
        meshes.push(node)
      }
      for(const child of node.children??[])visit(child,hidden||
        (node.visible===false||node.layers?.mask===0?objectId(node,'parent'):null))
    }
    visit(root,null)
  }
  if(!Array.isArray(meshes)||!meshes.length)q.missing('meshes')
  else for(const [i,mesh] of meshes.entries()){
    const info=q.inspect(objectId(mesh,'mesh-'+i),()=>scanMesh(mesh,{minArea,requireUV}))
    if(!info)continue
    metrics.meshes++
    if(info.indexed)metrics.indexedMeshes++
    metrics.samples+=info.triangles
    for(const k of ['vertices','triangles','draws','uvTriangles'])metrics[k]+=info[k]
  }
  return q.finish()
}

// AABB rejection only narrows the search. Require an actual intersection of
// the drawn world triangles. Deliberately permit point and shared-edge contact.
function bounds(points){
  const low=[Infinity,Infinity,Infinity],high=[-Infinity,-Infinity,-Infinity]
  for(const p of points)for(let k=0;k<3;k++){
    low[k]=Math.min(low[k],p[k]);high[k]=Math.max(high[k],p[k])
  }
  return {low,high}
}
function overlaps(a,b,eps){
  for(let k=0;k<3;k++)if(a.high[k]+eps<b.low[k]||b.high[k]+eps<a.low[k])return false
  return true
}
function tree(rows){
  const node=bounds(rows.flatMap(r=>[r.low,r.high]))
  node.size=rows.length
  if(node.size<=8)node.rows=rows
  else{
    const extent=sub(node.high,node.low),k=extent.indexOf(Math.max(...extent))
    rows.sort((a,b)=>(a.low[k]-b.low[k])+(a.high[k]-b.high[k]))
    const mid=node.size>>1
    node.children=[tree(rows.slice(0,mid)),tree(rows.slice(mid))]
  }
  return node
}
function surface(mesh){
  const rows=[]
  scanMesh(mesh,{minArea:0,requireUV:false},(p,offset)=>{
    const normal=unit(cross(sub(p[1],p[0]),sub(p[2],p[0])))
    rows.push({...bounds(p),p,offset,normal})
  })
  requireSample(rows.length,'emptyDraw')
  return tree(rows)
}
const distances=(a,b)=>a.p.map(p=>dot(sub(p,b.p[0]),b.normal))
function section(tri,d,axis,origin){
  const points=[]
  for(let i=0;i<3;i++){
    const j=(i+1)%3
    if(d[i]===0)points.push(tri.p[i])
    if(d[i]*d[j]<0)points.push(mix(tri.p[i],tri.p[j],d[i]/(d[i]-d[j])))
  }
  return points.map(p=>({p,t:dot(sub(p,origin),axis)})).sort((a,b)=>a.t-b.t)
}
function coplanarOverlap(a,b,eps){
  // Clip the first triangle to the second, then demand a point strictly
  // inside both. Identical triangles count, an edge between paving cells does not.
  const planes=tri=>tri.p.map((p,i)=>{
    const n=unit(cross(tri.normal,sub(tri.p[(i+1)%3],p)))
    return x=>dot(n,sub(x,p))
  })
  let polygon=a.p
  const clip=planes(b)
  for(const distance of clip){
    const next=[]
    for(let i=0;i<polygon.length;i++){
      const p=polygon[i],q=polygon[(i+1)%polygon.length],u=distance(p),v=distance(q)
      if(u>=0)next.push(p)
      if(u*v<0)next.push(mix(p,q,u/(u-v)))
    }
    if(next.length<3)return null
    polygon=next
  }
  const position=polygon.reduce((p,q,i)=>mix(p,q,1/(i+1)))
  return [...clip,...planes(a)].every(d=>d(position)>eps)?{position,kind:'coplanar'}:null
}
function contact(a,b,eps,coplanar){
  const u=distances(a,b),v=distances(b,a)
  if(coplanar&&u.every(d=>Math.abs(d)<=eps)&&v.every(d=>Math.abs(d)<=eps))
    return coplanarOverlap(a,b,eps)
  if([u,v].some(d=>Math.min(...d)>=-eps||Math.max(...d)<=eps))return null
  const axis=unit(cross(a.normal,b.normal))
  if(!axis)return null
  const [s,t]=section(a,u,axis,a.p[0]),[p,q]=section(b,v,axis,a.p[0])
  const start=s.t>p.t?s:p,end=t.t<q.t?t:q
  if(end.t-start.t<=eps)return null
  return {kind:'crossing',position:mix(start.p,end.p,.5),segment:[start.p,end.p]}
}
function findCrossing(a,b,eps,coplanar,metrics){
  if(!overlaps(a,b,eps))return null
  if(a.children&&(!b.children||a.size>=b.size)){
    for(const c of a.children){
      const hit=findCrossing(c,b,eps,coplanar,metrics)
      if(hit)return hit
    }
  }else if(b.children){
    for(const c of b.children){
      const hit=findCrossing(a,c,eps,coplanar,metrics)
      if(hit)return hit
    }
  }else for(const left of a.rows)for(const right of b.rows){
    if(!overlaps(left,right,eps))continue
    metrics.triangleTests++
    const hit=contact(left,right,eps,coplanar)
    if(hit)return {...hit,offset:left.offset,otherOffset:right.offset}
  }
  return null
}

// Only explicitly declared disjoint mesh pairs are checked. This is a
// surface test, not a solid-containment or a walkable-clearance certificate.
export function checkIntersections({layer,pairs,epsilon=1e-6,coplanar=true}={}){
  const metrics={pairs:0,triangles:0,triangleTests:0,intersections:0}
  const q=audit(layer,metrics),cache=new Map()
  function read(mesh,id){
    if(cache.has(mesh))return cache.get(mesh)
    const built=q.inspect(id,()=>surface(mesh))
    if(built){cache.set(mesh,built);metrics.triangles+=built.size}
    return built
  }
  if(!finite(epsilon)||epsilon<0||typeof coplanar!=='boolean')q.fail('pairs','pairLimits')
  else if(!Array.isArray(pairs)||!pairs.length)q.missing('pairs')
  else for(const [i,pair] of pairs.entries()){
    const id=name(pair?.id)?pair.id:'pair-'+i
    if(!pair?.a||!pair?.b){q.missing('pair',id);continue}
    if(pair.a===pair.b){q.fail(id,'selfPair');continue}
    const object=objectId(pair.a,id+'.a'),other=objectId(pair.b,id+'.b')
    const a=read(pair.a,object),b=read(pair.b,other)
    if(!a||!b)continue
    metrics.pairs++;metrics.samples++
    const hit=findCrossing(a,b,epsilon,coplanar,metrics)
    if(hit){
      metrics.intersections++
      q.fail(object,'intersection',{pair:id,other,...hit})
    }
  }
  return q.finish()
}
