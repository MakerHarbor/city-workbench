import assert from 'node:assert/strict'
import test from 'node:test'
import {checkMetricFrame,fitMetricFrame,metricFrame} from '../lib/metric-frame.mjs'

const projection={origin:[10,45],crs:'WGS84',order:'lnglat',mx:100000,mn:110000,
 bounds:[-2000,-2000,2000,2000]}
const setup={projection,origin:[10,45],headingDeg:90,datumM:7,metresPerUnit:2,verticalMetresPerUnit:3}
function near(actual,expected,eps=1e-7){
 assert.equal(actual.length,expected.length)
 actual.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<eps,actual+' vs '+expected))
}
test('clockwise local heading, scaled height and Three.js south are explicit',()=>{
 const f=metricFrame(setup),p=[2,3,4]
 near(f.toWorld(p),[6,19,4])
 near(f.fromWorld([6,19,4]),p)
 const g=[10+6/100000,45-4/110000,19]
 near(f.toGeo(p),g,1e-12)
 near(f.fromGeo(g),p)
 assert.equal(f.toGeo([0,0]).length,2)
 assert.equal(f.fromGeo([10,45]).length,2)
 const reversed=metricFrame({...setup,origin:[45,10],projection:{...projection,order:'latlng',origin:[45,10]}})
 near(reversed.toGeo(p),[g[1],g[0],19],1e-12)
 near(reversed.fromGeo([g[1],g[0],19]),p)
})

const fit=[
 {id:'west',role:'fit',local:[-2,0,1],geo:[10,45+4/110000,10]},
 {id:'east',role:'fit',local:[2,0,2],geo:[10,45-4/110000,13]},
 {id:'centre',role:'fit',local:[0,2],geo:[10+4/100000,45]}
]
const holdout={id:'independent',role:'holdout',local:[0,3,-1],geo:[10+9/100000,45+4/110000,16]}
const missing={id:'roof',role:'missing',reason:'No independent sightline'}
const solve=controls=>fitMetricFrame({projection,controls,verticalMetresPerUnit:3})
test('holdouts never affect fit, vertical calibration or coverage',()=>{
 const q=solve([...fit,holdout,missing]),f=q.frame
 near([f.headingDeg,f.metresPerUnit,f.datumM],[90,2,7])
 near(f.toWorld([2,3,4]),[6,19,4])
 assert.deepEqual(q.missing,[{id:missing.id,reason:missing.reason}])
 assert.equal(q.fit.horizontal.count,3)
 assert.equal(q.fit.vertical.count,2)
 assert.ok(q.fit.horizontal.maxM<1e-7)
 near([q.holdout.horizontal.rmsM,q.holdout.vertical.rmsM],[5,12])
 const other=solve([...fit,{...holdout,geo:[10.001,45,900]}])
 assert.deepEqual(other.frame.toWorld([1,2,3]),f.toWorld([1,2,3]))
 assert.equal(other.holdout.vertical.maxM,896)
})

test('unknown vertical offset, empty checks and withheld heights stay unknown',()=>{
 const rows=fit.map(r=>({...r,geo:r.geo.slice(0,2)}))
 const fitted=solve(rows),q=solve([...rows,holdout])
 assert.equal(fitted.holdout.horizontal.rmsM,null)
 assert.equal(q.frame.datumM,null)
 assert.equal(q.holdout.vertical.count,0)
 assert.equal(q.holdout.points[0].verticalM,null)
 near(q.frame.fromGeo([10,45]),[0,0])
 assert.throws(()=>q.frame.toWorld([0,0,0]),/datum/)
 assert.throws(()=>q.frame.fromGeo([10,45,10]),/datum/)
})

test('reject shared controls even with renamed IDs and unusable baselines',()=>{
 assert.throws(()=>solve([...fit,{...holdout,id:'east'}]),/distinct/)
 for(const field of ['geo','local'])assert.throws(()=>solve([...fit,{...holdout,[field]:fit[0][field]}]),/overlap/)
 assert.throws(()=>solve([fit[0],holdout]),/At least two/)
 assert.throws(()=>solve([fit[0],{...fit[1],local:fit[0].local}]),/Degenerate/)
 assert.throws(()=>solve([...fit,{...missing,reason:''}]),/missing/)
 assert.throws(()=>solve([...fit,{...holdout,role:'guess'}]),/Declare/)
})

test('a consistent mirrored pair, scale drift and an inverse-only error are visible',()=>{
 const f=metricFrame(setup),points=[{id:'platform',local:[-20,18,6]}]
 const ok=checkMetricFrame(f,{...f,points})
 assert.equal(ok.ok,true)
 near(ok.metresPerAxis,[2,2,3])
 const mirror=([x,y,z])=>[-x,y,z]
 const reflected={toWorld:p=>mirror(f.toWorld(p)),fromWorld:p=>f.fromWorld(mirror(p))}
 near(reflected.fromWorld(reflected.toWorld([1,2,3])),[1,2,3])
 const fail=checkMetricFrame(f,{...reflected,points})
 assert.equal(fail.ok,false)
 assert.equal(fail.firstFailure.id,'+Y')
 const changed=metricFrame({...setup,metresPerUnit:2.1})
 assert.equal(checkMetricFrame(f,changed).firstFailure.id,'+X')
 const inverse=checkMetricFrame(f,{...f,fromWorld:p=>f.fromWorld([p[0],p[1]+.02,p[2]])})
 near([inverse.firstFailure.forwardM,inverse.firstFailure.inverseM],[0,.02])
})

test('invalid units, coordinates, projection, extents and measurements fail closed',()=>{
 for(const key of ['metresPerUnit','verticalMetresPerUnit'])
   for(const value of [0,-1,NaN,Infinity])assert.throws(()=>metricFrame({...setup,[key]:value}))
 assert.throws(()=>metricFrame({...setup,projection:{...projection,crs:'unknown'}}))
 assert.throws(()=>metricFrame({...setup,headingDeg:NaN}))
 const f=metricFrame(setup)
 for(const p of [[2,,1],[2,NaN],[4,3,null],[2000,10],[2,1,3,4]])assert.throws(()=>f.toGeo(p))
 assert.throws(()=>f.fromWorld([2001,0,0]))
 assert.throws(()=>f.fromGeo([45,10]))
 assert.throws(()=>checkMetricFrame(f,{...f,toWorld:()=>[0,NaN,0]}))
 assert.throws(()=>checkMetricFrame(f,{...f,toleranceM:-1}))
})
