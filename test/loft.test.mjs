import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../vendor/dusk-three.mjs'
import {loft} from '../lib/loft.mjs'
import {checkStatic,packStatic} from '../lib/static-mesh.mjs'

// Synthetic data only. The module is reusable without any city or survey.
const id='taper-a'
const ring=[[76,-35],[104,-35],[104,-7],[76,-7],[76,-35]]
const polygon=points=>new Map([[id,{id,type:'Feature',properties:{height:'145','building:levels':'30'},
  geometry:{type:'Polygon',coordinates:[points]}}]])
const features=polygon(ring)
const spec={kind:'loft',id,height:148,occupiedHeight:130,levels:28,columns:24,
  baseDiameter:26,maxDiameter:30,maxLevel:10,upperDiameter:15}
const build=(options={},data=features)=>loft(T,{...spec,...options},data)
const close=(x,y,tol=1e-5)=>assert.ok(Math.abs(x-y)<tol,x+' vs '+y)

test('area centroid, structural dimensions, diagonal frame and independent static meshes',()=>{
  const {group,metrics:m,replace}=build()
  assert.deepEqual(replace,[id])
  assert.deepEqual(m.center,[90,-21])
  assert.deepEqual(group.position.toArray(),[90,0,21])
  assert.equal(m.columns,24)
  assert.equal(m.pairedColumns,12)
  assert.equal(m.meshes,group.children.length)
  assert.equal(group.children.filter(o=>o.userData.frame).length,3)
  assert.ok(m.litPanes>0&&m.litPanes<m.totalPanes)
  assert.equal(m.photo.samples,0)
  let triangles=0
  const box=new T.Box3().setFromObject(group,true)
  close(box.min.y,0)
  close(box.max.y,spec.height)
  const a=new T.Vector3(),b=new T.Vector3(),c=new T.Vector3()
  for(const mesh of group.children) {
    const {geometry:g,material}=mesh
    assert.ok(material.isMeshStandardMaterial&&material.vertexColors&&!material.map)
    const p=g.attributes.position,ix=g.index.array
    assert.ok(g.attributes.normal.array.every(Number.isFinite))
    for(let t=0;t<ix.length;t+=3) {
      a.fromBufferAttribute(p,ix[t])
      b.fromBufferAttribute(p,ix[t+1])
      c.fromBufferAttribute(p,ix[t+2])
      assert.ok(b.sub(a).cross(c.sub(a)).lengthSq()>1e-14,mesh.name)
      triangles++
    }
  }
  assert.equal(m.triangles,triangles)
  const ribs=group.children.find(o=>o.name.endsWith('/folded-column-face')).geometry.attributes.position
  for(const [height,diameter] of m.anchors.slice(0,-1)) {
    let widest=0
    for(let i=0;i<ribs.count;i++)if(Math.abs(ribs.getY(i)-height)<1e-4) {
      widest=Math.max(widest,2*Math.hypot(ribs.getX(i),ribs.getZ(i)))
    }
    close(widest,diameter)
  }
  checkStatic(packStatic(group))
})

test('bounded photo fit adjusts the actual envelope and leaves measured sizes in place',()=>{
  const prior=build()
  const rows=prior.metrics.profile.filter(([h])=>h>=.44&&h<=.72)
    .map(([h,w])=>[h,w+.008])
  const photo={widthBaseline:'max',profile:[[.1,2.2],...rows]}
  const after=build({photo})
  const m=after.metrics
  assert.deepEqual(m.anchors,prior.metrics.anchors)
  assert.equal(m.photo.samples,photo.profile.length)
  assert.equal(m.photo.rejected,1)
  assert.ok(m.photo.used>0)
  close(m.photo.beforeRmsM,.008*spec.maxDiameter)
  assert.ok(m.photo.afterRmsM<m.photo.beforeRmsM)
  assert.ok(m.profile.every(([,w])=>w>=0&&w<=1))
  assert.ok(m.profile[24][1]>prior.metrics.profile[24][1])
  const ribs=o=>o.group.children.find(x=>x.name.endsWith('/folded-column-face')).geometry.attributes.position.array
  assert.ok(ribs(after).some((n,i)=>n!==ribs(prior)[i]))
  const anchors=build({photo:{widthBaseline:'max',profile:[[.84,.54],[.88,.46]]}}).metrics.anchors
  close(anchors[2][0],spec.height*.86)
  close(anchors[2][1],spec.upperDiameter)
})

test('portable defaults, deterministic batching and variable occupancy',()=>{
  const a=loft(T,{kind:'loft',id},features)
  assert.equal(a.metrics.height,145)
  assert.equal(a.metrics.levels,30)
  const b=loft(T,{kind:'loft',id},polygon(ring.slice().reverse()))
  assert.deepEqual(packStatic(a.group),packStatic(b.group))
  const dark=build({occupancy:0}),bright=build({occupancy:1})
  assert.equal(dark.metrics.litPanes,0)
  assert.ok(bright.metrics.litPanes>bright.metrics.totalPanes*.65)
  assert.deepEqual(dark.metrics.profile,bright.metrics.profile)
})

test('malformed inputs fail before mesh allocation',()=>{
  assert.throws(()=>build({id:'missing'}),/footprint/)
  assert.throws(()=>build({},polygon(ring.slice(0,-1))),/closed/)
  assert.throws(()=>build({},polygon([[0,0],[1,1],[2,2],[0,0]])),/Degenerate/)
  assert.throws(()=>build({columns:25}),/even/)
  assert.throws(()=>build({maxLevel:99}),/maxLevel/)
  assert.throws(()=>build({height:Infinity}),/height/)
  assert.throws(()=>build({photo:{profile:[[.8,.5],[.2,.4]]}}),/increasing/)
  assert.throws(()=>build({photo:{profile:[[.9,NaN]]}}),/photo/)
  assert.throws(()=>build({photo:{profile:[[.4,.3]],widthBaseline:'unknown'}}),/photo/)
})

test('architectural glazing faces out over a recessed interior and preserves the fitted envelope',()=>{
  const photo={widthBaseline:'max',profile:[[.4,.97],[.69,.78],[.86,.48]]}
  const coarse=build({photo}),fine=build({photo,detail:'architectural'})
  assert.deepEqual(fine.metrics.anchors,coarse.metrics.anchors)
  assert.deepEqual(fine.metrics.profile,coarse.metrics.profile)
  assert.deepEqual(fine.metrics.center,coarse.metrics.center)
  assert.deepEqual(fine.replace,coarse.replace)
  assert.ok(fine.metrics.triangles>coarse.metrics.triangles)
  assert.ok(coarse.group.children.every(o=>!o.material.transparent))
  const surfaces=new Map(fine.group.children.map(mesh=>[mesh.material.name,mesh]))
  const mesh=surfaces.get('vision-glass'),m=mesh.material,p=mesh.geometry.attributes.position
  assert.equal(m.side,T.FrontSide)
  assert.equal(m.transparent,true)
  assert.equal(m.opacity,.47)
  assert.equal(m.depthWrite,false)
  assert.equal(mesh.geometry.index.count,6*fine.metrics.totalPanes)
  const normals=mesh.geometry.attributes.normal
  for(let i=0;i<p.count;i++) {
    assert.ok(p.getX(i)*normals.getX(i)+p.getZ(i)*normals.getZ(i)>0)
  }
  // Every occupied back wall has the same sill elevations as the clear
  // window in front of it. Compare radii locally to allow for the taper.
  const envelope=new Map()
  for(let i=0;i<p.count;i++)envelope.set(p.getY(i),Math.hypot(p.getX(i),p.getZ(i)))
  const back=surfaces.get('occupied-amber').geometry.attributes.position
  for(let i=0;i<back.count;i++) {
    assert.ok(envelope.get(back.getY(i))-Math.hypot(back.getX(i),back.getZ(i))>.35)
  }
  const bevel=surfaces.get('polished-bevel'),brushed=surfaces.get('brushed-steel')
  assert.ok(bevel.userData.frame&&brushed.userData.frame)
  assert.ok(bevel.material.roughness<brushed.material.roughness)
  for(const layer of ['screen-fabric','partitions','gasket','pendants','louvers'])assert.ok(surfaces.has(layer))
  const packed=packStatic(fine.group)
  checkStatic(packed)
  const glass=packed.meshes.find(o=>o.name.endsWith('/vision-glass'))
  assert.equal(glass.opacity,m.opacity)
  assert.equal(glass.front,true)
})

test('multiview refinement preserves constraint values and slopes and is opt-in',async()=>{
  const {fitLoftCorrection}=await import('../lib/loft-fit.mjs')
  const photo={widthBaseline:'max',profile:[[.4,.97],[.69,.78],[.86,.48]]}
  const original=build({photo})
  const {anchors}=original.metrics
  const rows=[[80,-.12],[90,.17],[95,.26],[100,.3],[110,.33],[118,.12],[136,-.1]]
  const second=rows.map(([y,v])=>[y,v*.55])
  function solve(other,weight) {
    return fitLoftCorrection(anchors,original.diameterAt,[
      {weight:1-weight,rows},{weight,rows:other}])
  }
  const fit=solve(second,.25),reverse=solve(second,.75)
  const doubled=solve(second.concat(second),.25)
  for(let i=0;i<fit.offsets.length;i++)close(fit.offsets[i],doubled.offsets[i],1e-10)
  assert.notDeepEqual(fit.offsets,reverse.offsets)
  const candidate=build({photo:{...photo,refinement:fit}})
  assert.equal(candidate.metrics.photo.refinement,fit.method)
  assert.deepEqual(candidate.metrics.anchors,anchors)
  assert.ok(candidate.diameterAt(106)>original.diameterAt(106))
  const dydx=(f,y)=>(f(y+.0001)-f(y-.0001))/.0002
  for(const [y,d] of anchors) {
    close(candidate.diameterAt(y),d,1e-9)
    close(dydx(candidate.diameterAt,y),dydx(original.diameterAt,y))
  }
  for(let y=anchors[1][0];y<spec.height-.25;y+=.25) {
    assert.ok(candidate.diameterAt(y)>=candidate.diameterAt(y+.25))
  }
  assert.deepEqual(build({photo}).metrics,original.metrics)
  assert.throws(()=>build({photo:{...photo,refinement:{...fit,offsets:[8]}}}),/refinement/)
  assert.throws(()=>solve([[20,NaN],[31,.5],[55,.1]],.25),/calibration row/)
})
