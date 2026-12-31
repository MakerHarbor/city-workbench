import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {checkSpatial} from '../lib/spatial.mjs'
import {demo} from '../lib/example.mjs'

const fixture=name=>JSON.parse(readFileSync(new URL('../examples/'+name+'.geojson',import.meta.url)))
const local=(...features)=>({type:'FeatureCollection',coordinates:'local-m',features})
const rect=(x,y,X,Y)=>[[x,y],[X,y],[X,Y],[x,Y],[x,y]]
const building=(id,coordinates,properties={})=>({type:'Feature',id,properties:{building:'yes',height:10,...properties},
 geometry:{type:'Polygon',coordinates}})
const box=(id,x,y,X,Y,tags)=>building(id,[rect(x,y,X,Y)],tags)
const lane=(id,coordinates,tags={})=>({type:'Feature',id,properties:{highway:'service',...tags},geometry:{type:'LineString',coordinates}})
const hall=()=>box('hall',0,0,10,10)

test('yard fixture identifies one overlap and accepts an independently verified correction',()=>{
 const source=fixture('spatial'),corrected=structuredClone(source),r=checkSpatial(source)
 assert.deepEqual(source,corrected)
 assert.equal(r.strictPass,false)
 assert.equal(r.summary.issues,1)
 assert.equal(r.summary.overlaps,1)
 assert.equal(r.summary.partOutlines,1)
 assert.equal(r.summary.verticalSeparations,1)
 const [hit]=r.issues
 assert.equal(hit.code,'building-overlap')
 assert.deepEqual(hit.ids,['hall','annex'])
 assert.equal(hit.overlapM2,12)
 assert.equal(hit.verticalM,6)
 assert.equal(hit.volumeM3,72)
 assert(hit.at[0]>=18&&hit.at[0]<=20&&hit.at[1]>=4&&hit.at[1]<=10)
 for(const p of corrected.features[1].geometry.coordinates[0])p[0]+=2
 assert(checkSpatial(corrected).strictPass)
 const gap=checkSpatial(corrected,{clearance:2})
 assert.equal(gap.summary.issues,1)
 assert.equal(gap.issues[0].gapM,1)
 assert.deepEqual(gap.issues[0].ids,['podium','gallery'])
 assert(checkSpatial(corrected,{clearance:1}).strictPass)
})
test('concavity, courtyards and reversed winding keep voids clear',()=>{
 const concave=building('L',[[[0,0],[10,0],[10,3],[4,3],[4,10],[0,10],[0,0]]])
 const insideVoid=box('kiosk',5,4,9,9)
 assert(checkSpatial(local(concave,insideVoid)).strictPass)
 assert.equal(checkSpatial(local(concave,box('cross',2,2,8,6))).issues[0].overlapM2,12)
 const court=building('court',[rect(0,0,12,12).reverse(),rect(2,2,10,10)])
 assert(checkSpatial(local(court,insideVoid)).strictPass)
 assert.equal(checkSpatial(local(court,box('slab',1,1,11,11))).issues[0].overlapM2,36)
 assert.equal(checkSpatial(local(court,box('side',0,3,5,9))).issues[0].overlapM2,12)
})
test('touching corners, shared walls and shared floor heights do not overlap',()=>{
 for(const b of [box('corner',10,10,14,14),box('wall',10,1,13,9),box('roof',0,0,10,10,{min_height:10,height:12})]){
  assert(checkSpatial(local(hall(),b),{clearance:2}).strictPass)
 }
 const near=box('near',10.3,10.4,12,14)
 assert.equal(checkSpatial(local(hall(),near),{clearance:1}).issues[0].gapM,.5)
})
test('diagonal crossing has a positive area with all vertices outside',()=>{
 const diamond=building('diamond',[[[5,-2],[12,5],[5,12],[-2,5],[5,-2]]])
 assert.equal(checkSpatial(local(hall(),diamond)).issues[0].overlapM2,82)
 const translated=local(hall(),diamond)
 for(const f of translated.features)for(const p of f.geometry.coordinates[0]){p[0]+=99000;p[1]-=98420}
 assert.equal(checkSpatial(translated).issues[0].overlapM2,82)
})
test('unknown, estimated and imperial elevations are accounted separately',()=>{
 const missing=box('unknown',1,1,2,2,{height:null})
 const unknown=checkSpatial(local(hall(),missing))
 assert.equal(unknown.issues[0].code,'height-unresolved')
 assert.equal(unknown.issues[0].volumeM3,null)
 assert.deepEqual(unknown.unknownHeights,['unknown'])
 missing.properties['building:levels']=4
 missing.properties['building:min_level']=3
 const [hit]=checkSpatial(local(hall(),missing)).issues
 assert.equal(hit.verticalM,.4)
 assert.equal(hit.intervals[1].heightSource,'levels')
 missing.properties={building:'office',height:'45 ft',min_height:'30 ft'}
 assert.equal(checkSpatial(local(hall(),missing)).issues[0].verticalM,.856)
 missing.properties.min_height='46 ft'
 assert.equal(checkSpatial(local(hall(),missing)).issues[0].reason,'invalid-elevation-range')
})
test('an envelope may contain its parts but sibling intersections remain visible',()=>{
 const part={'building:part':'yes'}
 const a=box('one',1,1,4,4,part),b=box('two',3,3,5,5,part)
 const r=checkSpatial(local(hall(),a,b))
 assert.equal(r.summary.partOutlines,2)
 assert.equal(r.summary.overlaps,1)
 assert.deepEqual(r.issues[0].ids,['one','two'])
 b.properties['building:parent']='other'
 assert.equal(checkSpatial(local(hall(),b)).summary.overlaps,1)
 assert.equal(checkSpatial(local(hall(),box('fence',5,2,11,9,part))).summary.overlaps,1)
})
test('road ribbons have butt ends, widths, grade exclusions and no duplicate bend totals',()=>{
 const road=lane('road',[[-2,-1],[8,-1],[8,5]],{width:4})
 const r=checkSpatial(local(hall(),road))
 assert.equal(r.summary.roadConflicts,1)
 assert.equal(r.issues[0].segmentOverlapM2,20)
 assert.equal(r.issues[0].segment,1)
 const near=lane('straight',[[-1,-2],[11,-2]],{width:4})
 assert(checkSpatial(local(hall(),near)).strictPass)
 near.properties.width=5
 assert.equal(checkSpatial(local(hall(),near)).issues[0].segmentOverlapM2,5)
 for(const tags of [{bridge:'yes'},{tunnel:true},{covered:'yes'},{layer:-1}]){
  const elevated=lane('other',[[0,4],[10,4]],tags)
  assert.equal(checkSpatial(local(hall(),elevated)).summary.excluded,1)
 }
 assert(checkSpatial(local(box('arch',1,2,10,10,{min_height:4}),road)).strictPass)
})
test('terrain support heights use edge sampling',()=>{
 const input=local(box('lower',0,0,5,1,{height:3}),box('upper',4,0,10,1,{height:3}))
 assert.equal(checkSpatial(input).summary.overlaps,1)
 input.terrain={bounds:[0,0,10,2],heights:[[0,10],[0,10]]}
 assert.equal(checkSpatial(input).summary.verticalSeparations,1)
})
test('WGS84 inputs yield metres and geographic source rows stay intact',()=>{
 const input=local(hall(),box('wing',8,1,12,4))
 delete input.coordinates
 for(const {geometry:g} of input.features)for(const p of g.coordinates[0]){
  p[0]=114+p[0]/(111195.08*Math.cos(.4));p[1]=.4*180/Math.PI+p[1]/111195.08
 }
 const r=checkSpatial(input)
 assert(Math.abs(r.issues[0].overlapM2-6)<.001)
 assert.equal(r.projection,'lonlat-local-approximation')
 assert.deepEqual(checkSpatial(fixture('courtyard')).unknownHeights,['B03'])
})
test('bad rings, holes and duplicate IDs cannot yield a clean check',()=>{
 const broken=box('open',0,0,4,4)
 broken.geometry.coordinates[0].pop()
 const crossing=building('crossing',[[[0,0],[8,8],[0,8],[6,0],[0,0]]])
 const outside=building('hole',[rect(0,0,10,10),rect(12,12,15,15)])
 const r=checkSpatial(local(hall(),hall(),broken,crossing,outside))
 assert.deepEqual(r.issues.map(x=>x.reason),['duplicate-id','invalid-or-open-coordinates','self-intersection','invalid-hole'])
 assert.equal(r.strictPass,false)
 for(const clearance of [-1,NaN,101,'1'])assert.throws(()=>checkSpatial(local(hall()),{clearance}))
})
test('bounds pruning skips the sparse district and preserves the one true pair',()=>{
 const source=local(...Array.from({length:500},(_,i)=>box(i,10*i,0,10*i+2,2)),box('last',1000,0,1001,2))
 const r=checkSpatial(source)
 assert.equal(r.summary.possiblePairs,125250)
 assert.equal(r.summary.candidatePairs,1)
 assert.deepEqual(r.issues[0].ids,['100','last'])
})
test('bundled waterfront and terrain fixtures reuse the same input format',()=>{
 const r=checkSpatial(fixture('waterfront'))
 assert.equal(r.summary.buildings,90)
 assert(r.strictPass)
 const d=checkSpatial(demo())
 assert.equal(d.summary.buildings,90)
 assert.equal(d.summary.overlaps,0)
 assert(d.terrain)
})
