import test from 'node:test'
import assert from 'node:assert/strict'
import {checkLayerMeshes,checkSharedEdges,checkReplacements,checkIntersections} from '../lib/layer-review.mjs'

const layer='roof'
const translation=(x=0,y=0,z=0)=>[1,0,0,0, 0,1,0,0, 0,0,1,0, x,y,z,1]
const triangle=[[0,0,0],[2,0,0],[0,2,0]]
const attr=(points,n=3)=>({array:Float32Array.from(points.flat()),itemSize:n,count:points.length})
const mesh=(name='tile',points=triangle)=>({
  name,isMesh:true,visible:true,material:{visible:true,opacity:1},matrixWorld:{elements:translation()},
  geometry:{attributes:{position:attr(points)},drawRange:{start:0,count:Infinity}}
})
function quad(){
  const m=mesh('quad',[...triangle,[2,2,0]])
  m.geometry.index={array:Uint16Array.of(0,1,2,2,1,3),count:6,itemSize:1}
  m.geometry.attributes.uv=attr([[0,0],[1,0],[0,1],[1,1]],2)
  return m
}
const preflight=(m,extra={})=>checkLayerMeshes({layer,meshes:[m],...extra})
const side=(object,points=[[0,0,0],[2,0,0]])=>({object,points,normal:[0,0,1]})
const join=(a=side('old'),b=side('new'),extra={})=>checkSharedEdges({layer,edges:[{id:'rim',a,b,...extra}]})
const plan=()=>({layer,retired:['former'],current:['roof'],meshes:['roof','roof'],
  collisions:[{id:'support',position:[3,1,0]}],probes:['glass']})
const pair=(a,b,extra={})=>checkIntersections({layer,pairs:[{id:'span',a,b}],...extra})
function fails(result,rule){
  assert.equal(result.ok,false,JSON.stringify(result))
  assert.equal(result.firstFailure.rule,rule,JSON.stringify(result))
  assert.equal(result.firstFailure.layer,layer)
  assert.deepEqual(result.firstFailure,result.failures[0])
  assert.deepEqual(JSON.parse(JSON.stringify(result)),result)
  return result.firstFailure
}

test('empty selections and missing layer evidence cannot produce a pass',()=>{
  for(const run of [checkLayerMeshes,checkSharedEdges,checkReplacements,checkIntersections]){
    const report=run({layer})
    fails(report,'missingEvidence')
    assert.ok(report.uncovered.length)
    assert.equal(report.metrics.samples,0)
  }
  assert.deepEqual(checkLayerMeshes({meshes:[mesh()]}).uncovered,['layer'])
  fails(checkLayerMeshes({layer,root:{children:[]}}),'missingEvidence')
  fails(checkIntersections({layer,pairs:[{}]}),'missingEvidence')
})

test('an indexed draw uses its index interval and active material groups',()=>{
  const m=quad(),g=m.geometry
  m.material=[m.material,{visible:true,map:{channel:0}}]
  g.groups=[{start:0,count:3,materialIndex:0},{start:3,count:3,materialIndex:1}]
  const report=preflight(m)
  assert.ok(report.ok)
  assert.deepEqual(report.metrics,{samples:2,issues:0,meshes:1,triangles:2,draws:2,
    vertices:4,indexedMeshes:1,uvTriangles:2})
  g.index.array[0]=86
  const failure=fails(preflight(m),'index')
  assert.equal(failure.offset,0)
  g.drawRange={start:3,count:3}
  const subset=preflight(m)
  assert.ok(subset.ok)
  assert.equal(subset.metrics.triangles,1)
  assert.equal(subset.metrics.vertices,3)
  m.material[0].visible=false
  assert.ok(preflight(m).ok,'unused material was not drawn')
  g.groups[1].materialIndex=9
  fails(preflight(m),'materialIndex')
})

test('empty and partial draws, uncovered indices and repeated submissions fail',()=>{
  const m=quad(),g=m.geometry
  g.drawRange.count=0
  fails(preflight(m),'emptyDraw')
  g.drawRange.count=5
  fails(preflight(m),'partialTriangle')
  g.drawRange.count=6
  m.material=[m.material]
  fails(preflight(m),'missingGroups')
  g.groups=[{start:0,count:3,materialIndex:0}]
  fails(preflight(m),'groupCoverage')
  g.groups.push(g.groups[0])
  fails(preflight(m),'groupCoverage')
})

test('basic and interleaved attributes are readable without a Three dependency',()=>{
  const m=mesh(),a=m.geometry.attributes
  a.position={count:3,itemSize:3,getX:i=>triangle[i][0],getY:i=>triangle[i][1],getZ:()=>0}
  const root={children:[m,quad()]}
  const report=checkLayerMeshes({layer,root})
  assert.equal(report.metrics.triangles,3)
  assert.ok(report.ok)
  root.visible=false
  fails(checkLayerMeshes({layer,root}),'hiddenMesh')
  m.parent=root
  fails(preflight(m),'hiddenMesh')
  delete m.parent
  a.position.itemSize=2
  fails(preflight(m),'attribute')
})

test('non-finite and collapsed positions fail at their world-space draw offset',()=>{
  const m=quad()
  m.geometry.attributes.position.array[4]=NaN
  assert.equal(fails(preflight(m),'position').vertex,1)
  m.geometry.attributes.position.array[4]=0
  m.matrixWorld.elements=translation(8,9,10)
  m.geometry.index.array[5]=2
  const f=fails(preflight(m),'degenerateFace')
  assert.equal(f.offset,3)
  assert.deepEqual(f.position,[8,11,10])
  assert.equal(f.object,'quad')
  m.matrixWorld.elements[5]=0
  fails(preflight(m),'singularMatrix')
  m.matrixWorld.elements[5]=Infinity
  fails(preflight(m),'matrix')
  m.matrixWorld.elements=translation()
  m.isInstancedMesh=true
  fails(preflight(m),'unsupportedMesh')
})

test('unreferenced NaN vertices still poison bounds, without adding triangles',()=>{
  const m=quad()
  m.geometry.drawRange.count=3
  assert.equal(preflight(m).metrics.vertices,3)
  m.geometry.attributes.position.array[9]=NaN
  const f=fails(preflight(m),'position')
  assert.equal(f.vertex,3)
  assert.equal(f.drawn,false)
})

test('UV integrity respects active texture channels and intentional unmapped meshes',()=>{
  const m=mesh()
  assert.ok(preflight(m).ok)
  fails(preflight(m,{requireUV:true}),'missingUV')
  m.material.map={channel:1}
  m.geometry.attributes.uv=attr([[0,0],[1,0],[0,1]],2)
  assert.equal(fails(preflight(m),'missingUV').field,'uv1')
  m.geometry.attributes.uv1=attr([[0,0],[1,0],[1,0]],2)
  fails(preflight(m),'collapsedUV')
  m.geometry.attributes.uv1.array[5]=1
  assert.ok(preflight(m).ok)
  m.geometry.attributes.uv.array[3]=NaN
  assert.equal(fails(preflight(m),'uv').vertex,1)
})

test('a hidden, empty or invalid material never counts as a rendered surface',()=>{
  const m=mesh()
  for(const [material,rule] of [[undefined,'material'],[{},'material'],[{visible:false},'hiddenMaterial'],
    [{opacity:0},'opacity'],[{color:{r:1,g:Infinity,b:0}},'materialValue']]){
    m.material=material
    fails(preflight(m),rule)
  }
  m.visible=false
  fails(preflight(m),'hiddenMesh')
})

test('shared edges use declared physical parameters, not vertex count or closest distance',()=>{
  const b={...side('new',[[0,0,0],[.2,0,0],[2,0,0]]),t:[0,.1,1]}
  const good=join(undefined,b)
  assert.ok(good.ok)
  assert.equal(good.metrics.samples,5)
  assert.equal(good.metrics.maxGap,0)
  delete b.t
  const f=fails(join(undefined,b),'edgeGap')
  assert.equal(f.edge,'rim')
  assert.equal(f.object,'new')
  assert.equal(f.other,'old')
  b.t=[0,0,1]
  fails(join(undefined,b),'edgeParameter')
  b.t=[0,.1,.99]
  fails(join(undefined,b),'edgeParameter')
})

test('a narrow interior detour or flipped middle normal fails even when endpoints agree',()=>{
  const b={...side('new',[[0,0,0],[1,0,0],[1.02,.06,0],[1.04,0,0],[2,0,0]]),t:[0,.5,.51,.52,1]}
  const bent=join(undefined,b)
  assert.equal(fails(bent,'edgeGap').t,.505)
  assert.equal(bent.metrics.maxGap,.06)
  b.points[2][1]=0
  b.normals=b.points.map((_,i)=>[0,0,i===2?-1:1])
  const flip=fails(join(undefined,b),'edgeNormalFlip')
  assert.equal(flip.t,.505)
  assert.deepEqual(flip.position,[1.01,0,0])
  b.normals[2]=[0,1,0]
  fails(join(undefined,b),'edgeAngle')
  b.normals=[]
  fails(join(undefined,b),'edgeNormals')
})

test('the normal angle is checked between knots and away from the midpoint',()=>{
  const n=deg=>[0,Math.cos(deg*Math.PI/180),Math.sin(deg*Math.PI/180)]
  // End errors 0 and 4 degrees. Midpoint error 2 degrees. Normalized
  // interpolation near the turn exceeds the 5 degree tolerance in between.
  const a={...side('a'),normals:[n(0),n(170)]}
  const b={...side('b'),normals:[n(0),n(174)]}
  const report=join(a,b)
  const f=fails(report,'edgeAngle')
  assert.ok(f.t>0&&f.t<.5)
  assert.ok(report.metrics.maxAngleErrorDeg>10)
  assert.ok(join(a,b,{angleDeg:20}).ok)
})

test('normal transforms include nonuniform scale, reflection and a declared right-angle joint',()=>{
  const a={...side('west',[[2,3,1],[0,3,1]]),normal:[-3,2,0]}
  const b={...side('east',[[0,0,0],[1,0,0]]),normal:[1,1,0],
    matrix:{elements:[-2,0,0,0, 0,3,0,0, 0,0,1,0, 2,3,1,1]}}
  assert.ok(join(a,b,{gap:0,angleDeg:0}).ok)
  a.normal=[0,0,1]
  fails(join(a,b),'edgeAngle')
  assert.ok(join(a,b,{expectedAngleDeg:90}).ok)
  b.matrix.elements[3]=.1
  fails(join(a,b),'matrix')
})

test('missing or degenerate edges and absent normal evidence do not pass',()=>{
  fails(join(undefined,side('new',[[0,0,0]])),'edgeEvidence')
  fails(join(undefined,side('new',[[0,0,0],[0,0,0]])),'edgeLength')
  fails(join(undefined,{...side('new'),normal:undefined}),'edgeNormals')
  fails(join(undefined,{...side('new'),normal:[0,0,0]}),'edgeNormal')
  fails(join(undefined,undefined,{angleDeg:NaN}),'edgeLimits')
})

test('retired IDs fail independently in mesh, collision and probe inventories',()=>{
  assert.ok(checkReplacements(plan()).ok)
  for(const channel of ['meshes','collisions','probes']){
    const options=plan()
    options[channel].push({id:'former',position:[1,2,3]})
    const f=fails(checkReplacements(options),'retiredRegistration')
    assert.equal(f.channel,channel)
    assert.equal(f.object,'former')
    assert.deepEqual(f.position,[1,2,3])
    options[channel]=[]
    assert.ok(checkReplacements(options).uncovered.includes(channel))
  }
  fails(checkReplacements({...plan(),current:['elsewhere']}),'missingCurrent')
  fails(checkReplacements({...plan(),current:['former']}),'reusedId')
  fails(checkReplacements({...plan(),probes:[{id:'support',position:[0,NaN,0]}]}),'registration')
})

test('a transformed piercing triangle is localized to a world segment and two offsets',()=>{
  const a=mesh(),b=mesh('pier',[[0,-1,-1],[0,3,-1],[0,1,1]])
  b.matrixWorld.elements=translation(.5)
  const f=fails(pair(a,b),'intersection')
  assert.deepEqual([f.object,f.other,f.kind,f.offset,f.otherOffset],['tile','pier','crossing',0,0])
  assert.deepEqual(f.position,[.5,.75,0])
  assert.equal(f.segment.length,2)
  b.matrixWorld.elements=translation(3)
  const clear=pair(a,b)
  assert.ok(clear.ok)
  assert.equal(clear.metrics.triangleTests,0)
  assert.equal(clear.metrics.samples,1)
  fails(pair(a,a),'selfPair')
})

test('shared edges and overlapping boxes alone do not establish a crossing',()=>{
  const a=mesh(),b=mesh('other',[[2,2,0],[0,2,0],[2,0,0]])
  assert.ok(pair(a,b).ok)
  const c=mesh('outside',[[1.5,1.5,0],[2.5,1.5,0],[1.5,2.5,0]])
  assert.ok(pair(a,c).ok)
  assert.equal(fails(pair(a,mesh('duplicate')),'intersection').kind,'coplanar')
  assert.ok(pair(a,mesh('duplicate'),{coplanar:false}).ok)
  assert.ok(pair(a,mesh('seam',[[0,0,0],[2,0,0],[0,0,2]])).ok)
})

test('broad-phase partitions both inputs and respects clipped indexed draws',()=>{
  const tiles=n=>Array.from({length:n},(_,i)=>triangle.map(([x,y,z])=>[x+5*i,y,z])).flat()
  const a=mesh('left',tiles(32)),b=mesh('right',tiles(12))
  b.matrixWorld.elements=translation(155)
  const f=fails(pair(a,b),'intersection')
  assert.equal(f.offset,31*3)
  assert.equal(f.otherOffset,0)
  b.geometry.index={array:Uint16Array.from({length:36},(_,i)=>i),itemSize:1,count:36}
  b.geometry.drawRange.start=3
  assert.ok(pair(a,b).ok)
  b.geometry.drawRange.count=0
  fails(pair(a,b),'emptyDraw')
})
