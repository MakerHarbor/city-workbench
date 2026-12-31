import {test} from 'node:test'
import assert from 'node:assert/strict'
import {clearView} from '../tools/clear-view.mjs'
const rectangle=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]]
const feature=(id,height,min_height,ring)=>({type:'Feature',id,properties:{building:'yes',height,min_height},geometry:{type:'Polygon',coordinates:[ring]}})
const site=(h=24,min=0)=>({type:'FeatureCollection',coordinates:'local-m',features:[
 feature('tower',40,0,rectangle(-10,90,20,12)),
 feature('wall',h,min,rectangle(-50,18,100,3))
]})
const look={cameras:[{name:'North',eye:[0,10,0],target:[0,20,-90],fov:55}]}
const req={ids:['tower'],shot:0}

test('new viewpoint clears an intervening envelope at the first acceptable whole metre',()=>{
 const district=site(),copy=structuredClone(district)
 const {report,cameras}=clearView(district,look,req)
 assert.equal(report.decision,'raised')
 assert.equal(report.before.blocked,240)
 assert.equal(report.before.blockers[0].id,'wall')
 assert(report.after.clear>=216)
 assert.equal(report.after.off,0)
 assert.deepEqual(cameras.cameras[0].target,look.cameras[0].target)
 assert.deepEqual(look.cameras[0].eye,[0,10,0])
 assert.deepEqual(copy,district)
 const second=clearView(district,look,{...req,maxLift:report.lift-1})
 assert.equal(second.report.decision,'declined')
 assert.deepEqual(second.cameras,look)
})
test('elevated crossing allows a view below it, targets behind the eye are not treated as visible',()=>{
 const {report}=clearView(site(50,30),look,req)
 assert.equal(report.decision,'already-clear')
 assert.equal(report.before.clear,240)
 const reverse={cameras:[{...look.cameras[0],target:[0,20,90]}]}
 const outside=clearView(site(),reverse,req)
 assert.equal(outside.report.before.off,240)
 assert.equal(outside.report.decision,'declined')
})
test('joint targets ignore internal overlap and invalid shot and IDs fail closed',()=>{
 const both=clearView(site(),look,{shot:0,ids:['tower','wall']})
 assert.equal(both.report.before.blocked,0)
 assert.equal(both.report.before.total,480)
 assert.throws(()=>clearView(site(),look,{shot:0,ids:['missing']}),/Missing building/)
 assert.throws(()=>clearView(site(),look,{shot:3,ids:['tower']}),/zero-based/)
 assert.throws(()=>clearView({...site(),coordinates:'lonlat'},look,req),/local-m/)
})
