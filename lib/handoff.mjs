// Pure, local acceptance checks. Evidence identifies observations or local
// reports. Supply anonymous IDs, never media, credentials or source paths.
import {digestReview,reviewReport} from './render-review.mjs'

const schema='city-workbench.handoff/1'
const layers=['geometry','visual','evidence']
const roles=['fit','regression','holdout']
const text=s=>typeof s==='string'&&s.trim().length>0
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const count=n=>Number.isSafeInteger(n)&&n>=0
const status=list=>list.includes('fail')?'fail':list.includes('incomplete')||!list.length?'incomplete':'pass'
const unique=list=>[...new Set(list)]

function labels(list,field){
 if(!Array.isArray(list)||!list.every(text))throw TypeError('Expected labels for '+field)
 return unique(list.map(s=>s.trim()))
}

// Accept canonical reviewReport, the CPU scout, and checks exposing
// metrics/firstFailure or pass/firstIssue. A scout's range is a measurement
// threshold. Only a frame review has a validated neighbouring frame window.
function sourceOf(row){
 const r=row.report??{}
 if(!record(r)||row.report!=null&&row.metrics!=null)throw TypeError('Use one report or metrics per check')
 const review=r.schema===1&&Object.hasOwn(r,'protectedScope')?reviewReport(r):null
 // A checkMultiview summary contains both regression and holdout scores.
 // Expose only this row's role, so a fit cannot satisfy a holdout limit.
 const grouped=row.layer==='evidence'&&roles.some(role=>record(r.summary?.[role]))
 const metrics=grouped?r.summary[row.role]??{}:row.metrics??review?.metrics??r.metrics??r.summary??r
 if(!record(metrics))throw TypeError('Expected numeric metrics')
 const issue=r.firstFailure??r.firstIssue??null
 if(issue!==null&&!record(issue))throw TypeError('Invalid source failure')
 for(const key of ['pass','passed','ok'])if(Object.hasOwn(r,key)&&typeof r[key]!=='boolean')
   throw TypeError('Invalid source verdict')
 return {r,metrics,issue,review}
}

function metric(metrics,path){
 // JSON Pointer also handles literal dots in keys such as camera.focalStep.
 if(path.startsWith('/')&&/~(?![01])/.test(path))throw TypeError('Invalid metric pointer')
 const keys=path.startsWith('/')?path.slice(1).split('/').map(k=>k.replaceAll('~1','/').replaceAll('~0','~')):path.split('.')
 if(!keys.every(text))throw TypeError('Invalid metric path')
 let v=metrics
 for(const key of keys){
   if(!(record(v)||Array.isArray(v))||!Object.hasOwn(v,key))return null
   v=v[key]
 }
 return v
}

function assess(row,spec,used){
 const {r,metrics,issue,review}=sourceOf(row)
 const {id,layer,owner,object,location,observed=null,total=null,thresholds={},role=null}=row
 const expected=row.expected??r.expected??spec.expected
 const protectedScope=unique([...spec.protectedScope,...labels(r.protectedScope??[],'protectedScope'),
   ...labels(row.protectedScope??[],'protectedScope')])
 const retest=row.retest??r.retest??spec.retest
 const evidence=labels(row.evidence??[],'evidence')
 const sampleIds=labels(row.sampleIds??[],'sampleIds')
 const independent=row.independent??false
 if(![owner,object,expected].every(text)||!(text(location)||Array.isArray(location)&&location.length&&
   location.every(Number.isFinite)||record(location)&&Object.keys(location).length))
   throw TypeError('Identify owner, object, location and expected result for '+id)
 if(layer==='evidence'?!roles.includes(role):role!==null)throw TypeError('Invalid evidence role for '+id)
 if(typeof independent!=='boolean'||independent&&role!=='holdout')throw TypeError('Invalid independence claim')
 if(sampleIds.length!==(row.sampleIds??[]).length)throw TypeError('Duplicate sample IDs')
 if(retest!==null&&!record(retest))throw TypeError('Expected a retest plan')
 if(!record(thresholds))throw TypeError('Expected metric thresholds')
 if(observed!==null&&!count(observed)||total!==null&&!count(total)||
    observed!==null&&total!==null&&observed>total)throw RangeError('Invalid coverage for '+id)
 // In a render host report frames counts observations and samples may
 // refer to multisampling. A mesh audit reports its count as samples.
 // Preserve explicit source verdicts and scope even when a producer puts
 // its measurements inside a metrics object or a per-role summary.
 const sources=r===metrics?[r]:[r,metrics]
 const empty=sources.some(source=>['frames','samples','observed','checked'].some(k=>{
   const v=source[k]
   return typeof v==='number'?v<=0:Array.isArray(v)&&!v.length
 }))
 const coverage=total&&observed!==null?(empty?0:observed/total):null
 const sourceLayer=text(r.layer)?r.layer:null
 const diagnostics=[]
 function flag(status,rule,detail={}){
   diagnostics.push({status,rule,check:id,layer,sourceLayer,role,owner,object,location,frame:null,...detail})
 }
 if(issue){
   const frame=issue.frameKnown!==false&&count(issue.frame)?issue.frame:null
   const context=review?{range:frame===null?null:issue.range,before:issue.before,after:issue.after}:
     r.summary||r.firstIssue?{threshold:issue.range??null}:{}
   flag('fail',text(issue.rule)?issue.rule:'sourceFailure',{...context,frame,
     sourceLayer:text(issue.layer)?issue.layer:sourceLayer,
     object:text(issue.object)?issue.object:object,position:issue.position??null,source:issue})
 }else if(sources.some(s=>s.status==='fail'||s.status==='failed'||s.pass===false||s.passed===false||
   s.ok===false&&s.status!=='incomplete'))flag('fail','sourceFailure')
 else if(sources.some(s=>s.status==='incomplete'))flag('incomplete','sourceIncomplete')
 if(layers.includes(sourceLayer)&&sourceLayer!==layer)flag('incomplete','layerMismatch')
 if(!observed||!total||empty)
   flag('incomplete','noSamples',{observed,total})
 else if(observed<total)flag('incomplete','partialCoverage',{observed,total})
 if(!evidence.length)flag('incomplete','missingEvidence')
 if(role==='holdout'){
   if(!independent||sources.some(s=>s.independent===false||s.scope?.independentAccuracy===false||
     s.independentAccuracy===false||s.role==='fit'||s.role==='regression'))flag('incomplete','unverifiedHoldout')
   if(!sampleIds.length)flag('incomplete','missingSampleIds')
   // It is valid to use disjoint physical IDs in one video. The same
   // observations may also be compared across two held-out methods.
   const reused=used.filter(other=>sampleIds.some(x=>other.sampleIds.includes(x))||
     (!sampleIds.length||!other.sampleIds.length)&&evidence.some(x=>other.evidence.includes(x)))
   if(reused.length)flag('incomplete','holdoutOverlap',{with:reused.map(o=>o.id)})
 }
 if(!Object.keys(thresholds).length)flag('incomplete','missingThresholds')
 for(const path of Object.keys(thresholds).sort()){
   const limit=thresholds[path]
   if(!record(limit)||!['min','max'].some(k=>Object.hasOwn(limit,k))||
      Object.entries(limit).some(([k,v])=>k==='unit'?!text(v):!['min','max'].includes(k)||!Number.isFinite(v))||
      limit.min>limit.max)throw RangeError('Invalid threshold for '+path)
   const value=metric(metrics,path)
   if(!Number.isFinite(value))flag('incomplete','missingMetric',{metric:path,value:null,threshold:limit})
   else if(value<limit.min||value>limit.max)flag('fail','threshold',{metric:path,value,threshold:limit})
 }
 const uncovered=unique([...labels(r.uncovered??[],'uncovered'),...labels(row.uncovered??[],'uncovered'),
   ...diagnostics.filter(d=>d.status==='incomplete').map(d=>d.rule+(d.metric?' '+d.metric:''))])
 const verdict=diagnostics.length?status(diagnostics.map(d=>d.status)):'pass'
 return {id,layer,sourceLayer,role,owner,object,location,expected,protectedScope,observed,total,coverage,
   metrics,thresholds,evidence,sampleIds,independent,uncovered,retest,diagnostics,
   status:verdict,ok:verdict==='pass',firstFailure:diagnostics.find(d=>d.status==='fail')??null}
}

// checks are in review priority order. Frames from different sources cannot
// be sorted on one clock. Keep each first failure and never pool fit samples
// with holdouts. uncovered names exclusions outside the declared sample plan.
// Every check needs id, layer, owner, object, location, observed, total,
// evidence: [id], metrics (or report) and thresholds: {path: {min?,max?,unit?}}.
// For evidence declare role. An independent holdout needs independent:true
// and stable sampleIds. One physical ID can have observations in many views.
export function handoffReport(input){
 // Validate before cloning so NaN, sparse arrays and getters cannot silently
 // turn into null, skipped checks, or different observations on a second read.
 digestReview({input})
 const spec=JSON.parse(JSON.stringify(input))
 if(!record(spec)||![spec.subject,spec.expected].every(text)||!Array.isArray(spec.checks))
   throw TypeError('Expected subject, expected result and checks')
 const {subject,expected}=spec
 spec.protectedScope=labels(spec.protectedScope,'protectedScope')
 if(!spec.protectedScope.length)throw TypeError('Identify protected scope')
 spec.retest??=null
 if(spec.retest!==null&&!record(spec.retest))throw TypeError('Invalid retest plan')
 const ids=new Set(),used=[]
 for(const row of spec.checks){
   if(!record(row)||!text(row.id)||ids.has(row.id.trim())||!layers.includes(row.layer))
     throw TypeError('Expected unique check IDs and a valid layer')
   row.id=row.id.trim()
   ids.add(row.id)
   if(row.layer==='evidence'&&row.role!=='holdout')used.push({id:row.id,
     sampleIds:labels(row.sampleIds??[],'sampleIds'),evidence:labels(row.evidence??[],'evidence')})
 }
 const checks=spec.checks.map(c=>assess(c,spec,used))
 const groups={},gaps=[]
 const reroute=checks.filter(c=>!c.ok).map(c=>({check:c.id,layer:c.layer,sourceLayer:c.firstFailure?.sourceLayer??c.sourceLayer,
   owner:c.owner,object:c.firstFailure?.object??c.object,location:c.location,position:c.firstFailure?.position??null,
   frame:c.firstFailure?.frame??null,status:c.status,rules:unique(c.diagnostics.map(d=>d.rule)),retest:c.retest}))
 for(const layer of layers){
   const rows=checks.filter(c=>c.layer===layer)
   const missing=!rows.length?'missingLayer':layer==='evidence'&&!rows.some(c=>c.role==='holdout')?'missingHoldout':null
   const verdict=status([...rows.map(c=>c.status),...(missing?['incomplete']:[])])
   groups[layer]={ok:verdict==='pass',status:verdict,checks:rows.map(c=>c.id),
     firstFailure:rows.find(c=>c.firstFailure)?.firstFailure??null}
   if(layer==='evidence')groups[layer].roles=Object.fromEntries(roles.map(role=>[role,rows.filter(c=>c.role===role).map(c=>c.id)]))
   if(missing){
     gaps.push(layer+' '+missing)
     reroute.push({check:null,layer,sourceLayer:null,owner:layer,object:subject,location:null,position:null,frame:null,
       status:'incomplete',rules:[missing],retest:spec.retest})
   }
 }
 const verdict=status(layers.map(layer=>groups[layer].status))
 const uncovered=unique([...labels(spec.uncovered??[],'uncovered'),
   ...checks.flatMap(c=>c.uncovered.map(s=>c.id+' '+s)),...gaps])
 const report={schema,subject,expected,protectedScope:spec.protectedScope,ok:verdict==='pass',status:verdict,
   layers:groups,checks,firstFailure:checks.find(c=>c.firstFailure)?.firstFailure??null,
   uncovered,reroute,retest:spec.retest}
 return {...report,digest:digestReview(report)}
}

// An accepted rerun must retain the original scope, checks and measurement
// limits. Adding a previously missing layer is allowed. A digest identifies
// a specific local snapshot, it does not authenticate external evidence.
export function compareHandoffs(before,after){
 for(const report of [before,after]){
   digestReview({report})
   const {digest,...body}=report
   if(body.schema!==schema||digestReview(body)!==digest)throw Error('Invalid handoff snapshot')
 }
 const scope=r=>digestReview([r.subject,r.expected,r.protectedScope])
 const contract=c=>digestReview([c.layer,c.sourceLayer,c.role,c.object,c.location,c.expected,c.protectedScope,
   c.total,c.thresholds,c.sampleIds])
 const changed=[],resolved=[],regressed=[]
 const byId=new Map(after.checks.map(c=>[c.id,c]))
 for(const prior of before.checks){
   const current=byId.get(prior.id)
   if(!current||contract(prior)!==contract(current))changed.push(prior.id)
   else if(!prior.ok&&current.ok)resolved.push(prior.id)
   else if(prior.ok&&!current.ok)regressed.push(prior.id)
 }
 const sameScope=scope(before)===scope(after)
 return {ok:after.ok&&sameScope&&!changed.length,before:before.digest,after:after.digest,
   sameScope,changed,resolved,regressed,reroute:structuredClone(after.reroute)}
}
