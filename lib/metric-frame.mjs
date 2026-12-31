// Linear display projection for one bounded region. See regionalFrame for
// origin, axis order, metres per degree and the east/south extent. Local
// +Z is up, heading is clockwise from north toward +Y. World is Three.js
// [east, up, south] in metres. A geographic height must use the same
// vertical datum as world Y. This module does not convert height datums.
import {regionalFrame} from './visit.mjs'

const finite=Number.isFinite
function vector(v,n=0){
 if(!Array.isArray(v)||!(n?v.length===n:v.length===2||v.length===3)||![...v].every(finite))
   throw TypeError('Expected a dense coordinate with finite numbers')
 return v
}
function positive(n){
 if(!(finite(n)&&n>0))throw RangeError('Scale must be positive and finite')
 return n
}
const difference=(a,b)=>a.map((v,i)=>v-b[i])
const mean=a=>a.reduce((s,n)=>s+n,0)/a.length
const length=a=>Math.hypot(...a)

// Two-component geography and local coordinates stay two-dimensional.
// A missing vertical reference cannot silently become sea level.
export function metricFrame({projection,origin,headingDeg,datumM=null,metresPerUnit=1,
                             verticalMetresPerUnit=metresPerUnit}={}){
 const map=regionalFrame(projection)
 const [e,,s]=map.project(vector(origin,2),0)
 if(!finite(headingDeg)||datumM!==null&&!finite(datumM))throw TypeError('Invalid heading or datum')
 positive(metresPerUnit)
 positive(verticalMetresPerUnit)
 const a=(headingDeg%360)*Math.PI/180,c=Math.cos(a),d=Math.sin(a)
 function offset(){
   if(datumM===null)throw Error('Missing vertical datum')
   return datumM
 }
 function eastSouth(x,y){
   return [e+metresPerUnit*(c*x+d*y),s+metresPerUnit*(d*x-c*y)]
 }
 function xy(x,z){
   return [(c*(x-e)+d*(z-s))/metresPerUnit,(d*(x-e)-c*(z-s))/metresPerUnit]
 }
 function toGeo(p){
   const [x,y,z]=vector(p)
   const g=map.unproject(...eastSouth(x,y))
   if(p.length===3)g.push(offset()+z*verticalMetresPerUnit)
   return vector(g)
 }
 function fromGeo(g){
   const [lng,lat,h]=vector(g)
   const [e,,s]=map.project([lng,lat],0),p=xy(e,s)
   if(g.length===3)p.push((h-offset())/verticalMetresPerUnit)
   return vector(p)
 }
 function toWorld(p){
   const [x,y,z]=vector(p,3),[east,south]=eastSouth(x,y)
   map.unproject(east,south)
   return vector([east,offset()+z*verticalMetresPerUnit,south],3)
 }
 function fromWorld(p){
   const [x,y,z]=vector(p,3)
   map.unproject(x,z)
   return vector([...xy(x,z),(y-offset())/verticalMetresPerUnit],3)
 }
 return Object.freeze({origin:Object.freeze([...origin]),headingDeg,datumM,metresPerUnit,
   verticalMetresPerUnit,toGeo,fromGeo,toWorld,fromWorld})
}

function stats(errors){
 if(!errors.length)return {count:0,medianM:null,p95M:null,rmsM:null,maxM:null}
 const v=[...errors].sort((a,b)=>a-b),n=v.length
 return {count:n,medianM:(v[(n-1)>>1]+v[n>>1])/2,p95M:v[Math.ceil(n*.95)-1],
   rmsM:Math.sqrt(mean(v.map(x=>x*x))),maxM:v[n-1]}
}

// Controls have a stable physical id, role 'fit' or 'holdout', and local
// and geo coordinates. A third component is optional on either side.
// A missing observation needs role 'missing' and a reason. The fitted
// XY similarity has no shear or reflection. Height is a separate offset
// at a specified vertical scale (by default the calibrated XY scale).
export function fitMetricFrame({projection,controls,verticalMetresPerUnit}={}){
 const map=regionalFrame(projection)
 if(!Array.isArray(controls))throw TypeError('Supply control points')
 const ids=new Set(),positions=new Map(),rows=[],missing=[]
 for(const row of controls){
   const {id,role,local,geo,reason}=row??{}
   if(typeof id!=='string'||!id.trim()||ids.has(id.trim()))throw Error('Expected distinct physical point IDs')
   ids.add(id.trim())
   if(role==='missing'){
     if(typeof reason!=='string'||!reason.trim())throw Error('Explain the missing observation')
     missing.push({id,reason})
     continue
   }
   if(role!=='fit'&&role!=='holdout')throw Error('Declare fit, holdout or missing for each point')
   const [x,y,z]=vector(local),[u,v,h]=vector(geo)
   for(const key of ['local/'+[x,y],'geo/'+[u,v]]){
     if(positions.has(key)&&positions.get(key)!==role)throw Error('Fit and holdout positions overlap')
     positions.set(key,role)
   }
   const [e,,s]=map.project([u,v],0)
   rows.push({id,role,x,y,z,e,n:-s,h})
 }
 const fit=rows.filter(r=>r.role==='fit')
 if(fit.length<2)throw Error('At least two distinct fit controls required')
 const [x,y,e,n]=['x','y','e','n'].map(k=>mean(fit.map(p=>p[k])))
 let dot=0,turn=0,sum=0
 for(const p of fit){
   const X=p.x-x,Y=p.y-y,E=p.e-e,N=p.n-n
   dot+=X*E+Y*N
   turn+=Y*E-X*N
   sum+=X*X+Y*Y
 }
 if(!finite(sum)||sum<=0||!(Math.hypot(dot,turn)>0))throw Error('Degenerate control baseline')
 const c=dot/sum,s=turn/sum,metresPerUnit=positive(Math.hypot(c,s))
 const vertical=positive(verticalMetresPerUnit===undefined?metresPerUnit:verticalMetresPerUnit)
 const heightPair=p=>finite(p.h)&&finite(p.z)
 const offsets=fit.filter(heightPair).map(p=>p.h-p.z*vertical)
 const datumM=offsets.length?mean(offsets):null
 const origin=map.unproject(e-c*x-s*y,-n-s*x+c*y)
 const frame=metricFrame({projection,origin,headingDeg:Math.atan2(turn,dot)*180/Math.PI,
   metresPerUnit,datumM,verticalMetresPerUnit:vertical})
 function score(role){
   const points=rows.filter(p=>p.role===role).map(p=>{
     const [east,,south]=map.project(frame.toGeo([p.x,p.y]),0)
     const horizontalM=Math.hypot(east-p.e,south+p.n)
     const verticalM=heightPair(p)&&datumM!==null?Math.abs(datumM+vertical*p.z-p.h):null
     return {id:p.id,horizontalM,verticalM}
   })
   return {points,horizontal:stats(points.map(p=>p.horizontalM)),
     vertical:stats(points.map(p=>p.verticalM).filter(finite))}
 }
 return {frame,fit:score('fit'),holdout:score('holdout'),missing}
}

// Compare an independently assembled scene with the declared registration.
// A mirror or a wrong scale can round-trip perfectly with its own inverse.
// Test both directions against the reference, then the geographic round trip.
export function checkMetricFrame(frame,{toWorld,fromWorld,points=[],toleranceM=1e-5}={}){
 if(!finite(toleranceM)||toleranceM<0)throw RangeError('Invalid metric tolerance')
 const axes=[[0,0,0],[1,0,0],[0,1,0],[0,0,1]].map((local,i)=>({id:['origin','+X','+Y','+Z'][i],local}))
 const scales=[frame.metresPerUnit,frame.metresPerUnit,frame.verticalMetresPerUnit]
 const ids=new Set()
 const checks=[...axes,...points].map(({id,local})=>{
   if(typeof id!=='string'||!id.trim()||ids.has(id))throw Error('Expected distinct check IDs')
   ids.add(id)
   const expected=frame.toWorld(local),actual=vector(toWorld([...local]),3)
   const inverse=vector(fromWorld([...expected]),3)
   const forwardM=length(difference(actual,expected))
   const localError=p=>length(difference(p,local).map((v,i)=>v*scales[i]))
   const inverseM=localError(inverse)
   const roundTripM=localError(frame.fromGeo(frame.toGeo(local)))
   const errorM=Math.max(forwardM,inverseM,roundTripM)
   if(!finite(errorM))throw Error('Non-finite metric error')
   return {id,expected,actual,forwardM,inverseM,roundTripM,errorM}
 })
 const basis=checks.slice(1,4).map(q=>difference(q.actual,checks[0].actual))
 const firstFailure=checks.find(q=>q.errorM>toleranceM)??null
 return {ok:!firstFailure,firstFailure,basis,metresPerAxis:basis.map(length),toleranceM,
   errors:stats(checks.map(q=>q.errorM)),checks}
}
