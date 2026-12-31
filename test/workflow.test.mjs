import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {focusedModel} from '../lib/workflow.mjs'
import {demo} from '../lib/example.mjs'
import {importGlb} from '../lib/landmark.mjs'
import {glb} from '../lib/glb.mjs'

function lot(id,north=0,properties={height:10}) {
  const a=north-6, b=north+6
  return {type:'Feature',id,properties:{building:'yes',...properties},
    geometry:{type:'Polygon',coordinates:[[[90,a],[110,a],[110,b],[90,b],[90,a]]]}}
}
const scene = (...features)=>({type:'FeatureCollection',coordinates:'local-m',features})
const block = ()=>scene(lot('south'),lot('north',20))
const view = (id,sign,weight=1)=>({id,weight,
  matrix:[.05,0,0,0, 0,.1,0,0, 0,0,sign/60,0, -5,-.8,0,1]})
const front = view('from-south',-1)
const brief = {width:40,height:40,views:[front]}
const tally = mesh=>mesh ? mesh.positions.length / 9 : 0

test('zero budgets retain proxy geometry and ranking without consuming detail work',async()=>{
  const {report,city}=await focusedModel(block(),{},{...brief,modelBudget:0,renderBudget:0})
  const f=report.focus
  assert.equal(f.detailTriangles,0)
  assert.equal(f.bakedSamples,0)
  assert.equal(tally(city.meshes.details),0)
  assert.ok(tally(city.meshes.buildings)>0)
  assert.equal(f.ranking[0].id,'south')
  assert.equal(f.ranking[0].pixels,400)
  assert.ok(!Object.hasOwn(f.ranking[0],'surface'))
  assert.deepEqual(f.initialSelection,['south'])
})

test('a closer facade occludes the entire back one and gets both assignments',async()=>{
  const caps={modelBudget:127,renderBudget:97}
  const {report,city}=await focusedModel(block(),{},{...brief,...caps})
  const f=report.focus
  const [near,far]=f.ranking
  assert.equal(near.id,'south')
  assert.equal(f.selectedCount,1)
  assert.equal(far.pixels,0)
  assert.equal(far.modelBudget+far.renderBudget,0)
  assert.equal(near.modelBudget,caps.modelBudget)
  assert.ok(near.detailTriangles>0 && near.detailTriangles<=caps.modelBudget)
  assert.equal(tally(city.meshes.details),near.detailTriangles)
  assert.equal(near.bakedSamples,caps.renderBudget)
  assert.equal(near.bakedSamples,f.bakedSamples)
  assert.ok(near.skyFraction>0 && near.skyFraction<1)
  assert.equal(Object.values(city.meshes).reduce((s,m)=>s+tally(m),0),report.triangles)
  const noBake=await focusedModel(block(),{},{...brief,...caps,renderBudget:0})
  assert.deepEqual(city.meshes.buildings.positions,noBake.city.meshes.buildings.positions)
  assert.notDeepEqual(city.meshes.buildings.colors,noBake.city.meshes.buildings.colors)
})

test('opposing shots reverse the visibility order with weighted duration',async()=>{
  const {report}=await focusedModel(block(),{},{...brief,top:1,views:[front,view('from-north',1,3)]})
  const f=report.focus
  assert.equal(f.topShare,.75)
  assert.deepEqual(f.ranking.map(x=>[x.id,x.pixels,x.bestView,x.selected]),
    [['north',1200,'from-north',true],['south',400,'from-south',false]])
  assert.equal(f.ranking[1].renderBudget,0)
})

test('default survey preserves geographic inputs, roads, courtyard and missing-height evidence',async()=>{
  const original=readFileSync(new URL('../examples/courtyard.geojson',import.meta.url),'utf8')
  const input=JSON.parse(original)
  const {report,city}=await focusedModel(input,{}, {})
  assert.deepEqual(input,JSON.parse(original))
  assert.equal(report.mode,'lonlat-local-approximation')
  assert.deepEqual(report.stats,{buildings:3,roads:1,known:1,estimated:1,unknown:1})
  assert.ok(report.issues.some(x=>x.id==='B03'&&x.reason==='height-unknown'))
  const f=report.focus
  assert.equal(f.width,320)
  assert.equal(f.height,180)
  assert.equal(f.views.length,3)
  assert.equal(f.selectedCount,3)
  assert.deepEqual(f.ranking.map(x=>x.id).sort(),['B01','B02','B03'])
  assert.equal(f.ranking.find(x=>x.id==='B01').detailTriangles,0)
  assert.equal(f.ranking.find(x=>x.id==='B03').bakedSamples,0)
  assert.ok(f.detailTriangles>0 && f.detailTriangles<=f.modelBudget)
  assert.ok(f.bakedSamples>0 && f.bakedSamples<=f.renderBudget)
  assert.equal(f.detailTriangles,tally(city.meshes.details))
})

test('underground records are skipped while mixed-use buildings with basements remain',async()=>{
  const input=scene(lot('station',0,{location:'underground'}),lot('garage',20,{building:'underground'}),
    lot('mall',40,{'building:levels':4,'building:levels:underground':2}))
  const {report}=await focusedModel(input,{assume:16},{})
  assert.deepEqual(report.issues.map(x=>[x.id,x.reason]),[['station','below-ground'],['garage','below-ground']])
  assert.equal(report.skipped,2)
  assert.deepEqual(report.focus.initialSelection,['mall'])
  assert.equal(report.objects[0].height,12.8)
})

test('source IDs may coincide with internal occluder labels',async()=>{
  const {report}=await focusedModel(scene(lot('@terrain')),{},brief)
  assert.deepEqual(report.focus.initialSelection,['@terrain'])
})

test('an imported opaque GLB blocks a facade without collecting a budget',async()=>{
  const positions=[-10,0,0, 10,0,0, 10,10,0, 10,10,0, -10,10,0, -10,0,0]
  const bytes=glb({meshes:{screen:{positions,colors:positions.map(()=>.3)}}})
  const input=scene(lot('@hero:landmark'))
  const {report,city}=await focusedModel(input,{landmark:{coords:[100,-9,20],importGlb,bytes}},brief)
  assert.equal(tally(city.meshes.landmark),2)
  assert.equal(report.focus.views[0].occludedPixels,400)
  assert.equal(report.focus.selectedCount,0)
  assert.equal(report.focus.totalPixels,0)
  assert.equal(report.focus.ranking.length,1)
  assert.equal(report.focus.ranking[0].id,'@hero:landmark')
  assert.equal(report.focus.detailTriangles+report.focus.bakedSamples,0)
})

test('a road-only scene produces a valid empty ranking', async()=>{
  const road={id:'lane',type:'Feature',properties:{highway:'residential'},
    geometry:{type:'LineString',coordinates:[[80,-12],[120,-12]]}}
  const {report}=await focusedModel(scene(road),{},brief)
  assert.equal(report.stats.roads,1)
  assert.deepEqual(report.focus.ranking,[])
  assert.equal(report.focus.unallocated.modelBudget,report.focus.modelBudget)
  assert.equal(report.focus.unallocated.renderBudget,report.focus.renderBudget)
})

test('repeated synthetic builds do not mutate source viewpoints or duplicate a GLB landmark',async()=>{
  const input=demo(), original=structuredClone(input.viewpoints)
  const bytes=readFileSync(new URL('../examples/arch.glb',import.meta.url))
  const options={example:true,landmark:{coords:[36,-56,17],bytes,importGlb}}
  const first=await focusedModel(input,options,{top:3})
  const second=await focusedModel(input,options,{top:3})
  assert.deepEqual(input.viewpoints,original)
  assert.equal(first.city.landmarks.filter(x=>x.name==='Landmark').length,1)
  assert.equal(first.report.focus.ranking.length,90)
  assert.deepEqual(second.report,first.report)
  assert.deepEqual(second.city.meshes.buildings,first.city.meshes.buildings)
})

test('reject invalid focus requests and excessive sky sampling',async()=>{
  await assert.rejects(focusedModel(block(),{},[]),/focus/)
  await assert.rejects(focusedModel(block(),{},{renderBudget:100001}),/100000/)
})

// Synthetic calibration for an east-facing, level, 500 px focal length camera.
// It tests the evidence gates without treating generated coordinates as photos.
function photo(x=100,h=0) {
  const anchor=(id,north,z)=>({id,point:[100,north,z],pixel:[400-5*north,400-5*z]})
  return {width:800,height:600,camera:[0,0,20],projection:'pinhole',headingRad:0,tolerancePx:1,
    controls:[anchor('left',30,20),anchor('right',-30,5),anchor('high',12,40)],
    checks:[anchor('check',-12,10)],
    targets:[{id:'target',point:[x,0,h],pixel:[400,300-5000/x],source:'placeholder'}]}
}
const target = (properties={})=>scene(lot('target',0,properties))

test('photo updates require opt-in and regenerate a selected placeholder without altering its source',async()=>{
  for (const assume of [0,9]) {
    const input=target(),copy=structuredClone(input)
    const spec={photo:photo(100,assume)}
    const preview=await focusedModel(input,{assume},spec)
    assert.equal(preview.report.focus.photo.status,'passed')
    assert.equal(preview.report.objects[0].height,assume||null)
    assert.deepEqual(preview.report.focus.photoUpdates,{})
    const {report,city}=await focusedModel(input,{assume},{...spec,applyPhoto:true})
    assert.deepEqual(input,copy)
    assert.ok(Math.abs(report.focus.photoUpdates.target-30)<1e-6)
    assert.equal(report.objects[0].source,'photo-estimate')
    assert.equal(report.stats.estimated,1)
    assert.equal(report.stats.known,0)
    assert.equal(report.focus.ranking[0].review,'photo-estimate')
    assert.ok(report.focus.ranking[0].pixels>preview.report.focus.ranking[0].pixels)
    assert.ok(Math.abs(Math.max(...city.meshes.buildings.positions.filter((_,i)=>i%3===1))-30)<1e-6)
    assert.ok(report.focus.detailTriangles>0)
  }
})

test('independent check, visibility, source status and matching footprint are mandatory',async()=>{
  for (const [name,overrides,options] of [
    ['absent check', p=>{p.checks=[]}],
    ['bad check', p=>{p.checks[0].pixel[1]+=20}],
    ['hidden anchor',p=>{p.targets[0].occluded=true}],
    ['horizontal mismatch',p=>{p.targets[0].pixel[0]+=9}],
    ['wrong roof',p=>Object.assign(p,photo(80))],
    ['stale height',p=>Object.assign(p,photo(100,11))],
    ['preserved source',p=>{p.targets[0].source='field'}],
    ['unselected',()=>{}, {top:0}]
  ]) {
    const p=photo()
    overrides(p)
    const {report}=await focusedModel(target(),{},{photo:p,applyPhoto:true,...options})
    assert.deepEqual(report.focus.photoUpdates,{},name)
    assert.equal(report.objects[0].source,'unknown',name)
  }
  for (const [props,h] of [[{height:9},9],[{'building:levels':5},16]]) {
    const {report}=await focusedModel(target(props),{},{photo:photo(100,h),applyPhoto:true})
    assert.deepEqual(report.focus.photoUpdates,{})
    assert.equal(report.objects[0].height,h)
  }
})

test('a pixel for a point inside the courtyard void cannot set the roof height',async()=>{
  const input=target()
  input.features[0].geometry.coordinates.push([[98,-2],[98,2],[102,2],[102,-2],[98,-2]])
  const {report}=await focusedModel(input,{},{photo:photo(),applyPhoto:true})
  assert.equal(report.focus.photo.status,'passed')
  assert.deepEqual(report.focus.initialSelection,['target'])
  assert.deepEqual(report.focus.photoUpdates,{})
  assert.equal(report.objects[0].source,'unknown')
})

test('automatic height correction rejects unaligned elevations and geographic coordinates',async()=>{
  const terrain={bounds:[80,-20,120,20],heights:[[0,1],[2,3]]}
  const geo=JSON.parse(readFileSync(new URL('../examples/courtyard.geojson',import.meta.url),'utf8'))
  for (const input of [{...target(),terrain},geo]) {
    await assert.rejects(focusedModel(input,{},{applyPhoto:true,photo:photo()}),/flat local-m/)
  }
})

function roofStudy() {
  const p=photo()
  delete p.targets
  const ring=target().features[0].geometry.coordinates[0].slice(0,-1)
  // Surveyed top is 30 m. Project the roof edge from 19 m to 30 m.
  const sample=q=>[400-500*(6-12*q)/110,300+500*(1-11*q)/110]
  p.roof={id:'target',top:30,ring,samples:[sample(0),sample(.5),sample(1)],checks:[sample(.3),sample(.8)]}
  return p
}

test('checked roof projection changes the mesh while preserving the supplied maximum',async()=>{
  const p=roofStudy(), input=target({height:30})
  const before=await focusedModel(input,{},{photo:p})
  const {city,report}=await focusedModel(input,{},{photo:p,applyPhoto:true})
  assert.equal(before.report.focus.roofUpdate,null)
  assert.equal(report.focus.photo.roof.status,'passed')
  assert.equal(report.focus.roofUpdate,'target')
  assert.equal(report.focus.ranking[0].review,'single-view-roof')
  assert.deepEqual(report.focus.photoUpdates,{})
  assert.equal(report.objects[0].height,30)
  assert.equal(report.objects[0].source,'field')
  const xyz=city.meshes.buildings.positions
  assert.notDeepEqual(xyz,before.city.meshes.buildings.positions)
  const heights=xyz.filter((_,i)=>i%3===1)
  assert.ok(heights.some(h=>Math.abs(h-19)<1e-6))
  assert.ok(Math.abs(Math.max(...heights)-30)<1e-6)
  assert.ok(xyz.every(Number.isFinite))
})

test('a mismatched, hidden or unchecked photo roof does not change the mesh',async()=>{
  const input=target({height:30})
  const baseline=await focusedModel(input,{}, {})
  for (const change of [
    p=>{p.roof.id='another'},
    p=>{p.roof.checks=[]},
    p=>{p.roof.ring[0][0]-=.2},
    p=>{p.roof.checks[0][1]+=20}
  ]) {
    const p=roofStudy()
    change(p)
    const r=await focusedModel(input,{},{photo:p,applyPhoto:true})
    assert.equal(r.report.focus.roofUpdate,null)
    assert.deepEqual(r.city.meshes.buildings.positions,baseline.city.meshes.buildings.positions)
  }
  const r=await focusedModel(input,{},{photo:roofStudy(),applyPhoto:true,top:0})
  assert.equal(r.report.focus.roofUpdate,null)
})

test('accept a closed roof ring but never fit an assumed maximum',async()=>{
 const photo=roofStudy()
 photo.roof.ring.push([...photo.roof.ring[0]])
 const focus={photo,applyPhoto:true}
 const a=await focusedModel(target({height:30}),{},focus)
 assert.equal(a.report.focus.roofUpdate,'target')
 const b=await focusedModel(target(),{assume:30},focus)
 assert.equal(b.report.focus.roofUpdate,null)
})


test('explicit photo requests expose skipped changes to strict build and verify',async()=>{
  await assert.rejects(focusedModel(block(),{},{applyPhoto:true}),/requires photo/)
  const r=await focusedModel(target({height:30}),{},{photo:roofStudy(),applyPhoto:true,top:0})
  assert.ok(r.report.issues.some(x=>x.reason==='photo-roof-not-applied'))
  const p=photo()
  p.checks[0].pixel[1]+=30
  const h=await focusedModel(target({height:10}),{},{photo:p,applyPhoto:true})
  assert.ok(h.report.issues.some(x=>x.reason==='photo-fit-needs-review'))
  assert.ok(h.report.issues.some(x=>x.reason==='photo-height-not-applied'))
  assert.equal(h.report.objects[0].height,10)
})
