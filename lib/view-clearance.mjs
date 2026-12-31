// Local linear coordinates. Camera orientation is [x,y,z,w], +X right,
// +Y image up and -Z forward. All distances use one caller-defined unit.
const finite=Number.isFinite
const vector=(v,n)=>Array.isArray(v)&&v.length===n&&Array.from(v).every(finite)
const label=v=>typeof v==='string'&&v.trim().length>0
const add=(a,b,t=1)=>a.map((x,i)=>x+t*b[i])
const delta=(a,b)=>add(a,b,-1)
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0)
const length=a=>Math.hypot(...a)
const cross=([a,b,c],[x,y,z])=>[b*z-c*y,c*x-a*z,a*y-b*x]
function unit(a){
 const n=length(a)
 if(!finite(n)||!n)throw Error('Degenerate direction')
 return a.map(x=>x/n)
}
function rotate(q,d){
 const t=cross(q,d).map(x=>2*x)
 return unit(add(add(d,t,q[3]),cross(q,t)))
}

function snapshot(v,frame){
 if(!label(v?.id)||!vector(v.position,3)||!vector(v.quaternion,4)||
    Math.abs(length(v.quaternion)-1)>.001||!finite(v.focal)||v.focal<=0||
    !vector(v.viewport,2)||!v.viewport.every(x=>Number.isSafeInteger(x)&&x>=2)||
    (v.principal!==undefined&&!vector(v.principal,2))||
    (v.floor!==undefined&&!finite(v.floor))||(v.cut!==undefined&&typeof v.cut!=='boolean')||
    (v.k1!==undefined&&v.k1!==0))throw Error('Invalid rectified view at index '+frame)
 return {frame,id:v.id,position:v.position.slice(),quaternion:unit(v.quaternion),focal:v.focal,
   viewport:v.viewport.slice(),principal:v.principal?.slice()??v.viewport.map(x=>x/2),
   floor:v.floor??null,cut:!!v.cut}
}

// Pixel centres in the rectified crop. Sample the middle, eight neighbours
// at 10% offsets, then the four side midpoints and all four corners.
function rays(view){
 const {viewport:[w,h],principal:[cx,cy],focal:f}=view
 const samples=[]
 function push(kind,i,j,x,y){
   const pixel=[w/2+i*x,h/2+j*y]
   const direction=rotate(view.quaternion,[pixel[0]-cx,cy-pixel[1],-f])
   samples.push({kind,pixel,direction})
 }
 push('centre',0,0,0,0)
 for(const [kind,x,y] of [['inner',w/10,h/10],['edge',(w-1)/2,(h-1)/2]])
   for(const i of [-1,0,1])for(const j of [-1,0,1])if(i||j)push(kind,i,j,x,y)
 return samples
}

const defaults={near:0,far:25,requireCentre:false,eye:null,floor:.01,
 maxGap:null,maxStep:.04,horizontal:.001,vertical:.01}
function thresholds(limits){
 if(!limits||typeof limits!=='object'||Array.isArray(limits)||
    Object.keys(limits).some(k=>!Object.hasOwn(defaults,k)))throw Error('Unknown clearance limit')
 const t={...defaults,...limits}
 if(![t.near,t.far,t.floor,t.maxStep,t.horizontal,t.vertical].every(v=>finite(v)&&v>=0)||
    t.near>=t.far||!t.maxStep||typeof t.requireCentre!=='boolean'||
    t.maxGap!==null&&!(finite(t.maxGap)&&t.maxGap>0)||
    t.eye!==null&&(!vector(t.eye,2)||t.eye[0]<0||t.eye[0]>t.eye[1]))throw Error('Invalid clearance limit')
 if(t.eye)t.eye=t.eye.slice()
 return t
}

// Real intersections and movement policies stay in the host. The host must
// explicitly classify each nearest hit, including glass or cutout materials.
// Sparse mode never connects independent views. An explicit motion mode tests
// a broken line hypothesis, always carrying forward the last resolved point.
export function checkViewClearance({views,scene,up=[0,1,0],mode='sparse',eyeHeight=null,limits={}}={}){
 if(!Array.isArray(views)||!views.length||!vector(up,3)||Math.abs(length(up)-1)>1e-6||
    !['sparse','walk','fly'].includes(mode)||typeof scene?.support!=='function'||
    typeof scene.cast!=='function'||mode!=='sparse'&&typeof scene.resolve!=='function')
   throw Error('Supply views, a unit up axis and synchronous scene probes')
 const t=thresholds(limits),samples=Array.from(views,snapshot),rows=[]
 if(new Set(samples.map(s=>s.id)).size!==samples.length)throw Error('Repeated view ID')
 if(eyeHeight!==null&&(mode==='sparse'||!finite(eyeHeight)||eyeHeight<=0||samples.some(v=>v.floor===null)))
   throw Error('A fixed motion eye needs a positive height and an explicit floor at every view')
 up=unit(up)
 const counter=()=>({tested:0,hits:0,blocked:0})
 const metrics={frames:samples.length,mode,eyeHeight,up,limits:t,
   supportChecks:0,heightChecks:0,floorChecks:0,failedSupports:0,
   rays:{centre:counter(),inner:counter(),edge:counter()},
   segments:0,steps:0,failedSteps:0,maxGap:0,widestPair:null,maxStep:0,maxResolvedStep:0,
   maxHorizontal:0,maxVertical:0,firstMotionFailure:null,failedChecks:0}
 const uncovered=['Unsampled rays and optical transparency',
   'Independent pose accuracy and physical scale']
 let firstFailure=null,actual,prior
 for(const view of samples){
   const {frame,id,position,floor}=view
   const row={id,frame,support:null,eye:null,rays:[],motion:null,probes:[]}
   rows.push(row)
   function check(object,rule,value,range,extra={}){
     if(!finite(value))throw Error('Non-finite measurement at '+id)
     row.probes.push({object,rule,value,range})
     if((range[0]===null||value>=range[0])&&(range[1]===null||value<=range[1]))return
     metrics.failedChecks++
     // render-review uses a frame window here. The measurement range belongs
     // to the spatial probe supplied to frame-scout, not the frame window.
     firstFailure??={frame,object,rule,range:[0,samples.length-1],
       before:frame?frame-1:null,after:frame+1<samples.length?frame+1:null,
       detail:{id,value,limits:range,...extra}}
   }
   if(mode!=='sparse'){
     const target=eyeHeight===null?position:add(position,up,floor+eyeHeight-dot(position,up))
     if(!vector(target,3))throw Error('Non-finite motion target')
     if(!frame||view.cut)actual=target
     else{
       const from=samples[frame-1].id,span=delta(target,prior),gap=length(span)
       const steps=Math.max(1,Math.ceil(gap/t.maxStep))
       if(!finite(gap)||metrics.steps+steps>1000000)throw Error('Excessive motion sampling')
       const segment=row.motion={from,to:id,gap,steps,failedSteps:0,first:null}
       metrics.segments++
       metrics.steps+=steps
       if(!metrics.widestPair||gap>metrics.maxGap){
         metrics.maxGap=gap
         metrics.widestPair=[from,id]
       }
       metrics.maxStep=Math.max(metrics.maxStep,gap/steps)
       if(t.maxGap!==null)check('camera','stationGap',gap,[0,t.maxGap],{from})
       for(let j=1;j<=steps;j++){
         const goal=j===steps?target:add(prior,span,j/steps)
         const next=scene.resolve({from:actual.slice(),to:goal.slice(),mode,id,step:j,steps})
         if(!vector(next,3))throw Error('Invalid resolved position at '+id)
         const error=delta(next,goal),z=dot(error,up)
         const vertical=Math.abs(z),horizontal=length(add(error,up,-z)),move=length(delta(next,actual))
         if(![horizontal,vertical,move].every(finite))throw Error('Invalid motion distance')
         metrics.maxHorizontal=Math.max(metrics.maxHorizontal,horizontal)
         metrics.maxVertical=Math.max(metrics.maxVertical,vertical)
         metrics.maxResolvedStep=Math.max(metrics.maxResolvedStep,move)
         if(horizontal>t.horizontal||vertical>t.vertical){
           metrics.failedSteps++;segment.failedSteps++
           segment.first??={from,to:id,step:j,steps,horizontal,vertical,
             requested:goal,resolved:next.slice()}
           metrics.firstMotionFailure??=segment.first
         }
         actual=next.slice()
       }
       check('camera','motion',segment.failedSteps,[0,0],{step:segment.first})
     }
     prior=target
   }
   const support=scene.support({position:position.slice(),up:up.slice(),id})
   metrics.supportChecks++
   if(support!==null&&(!finite(support?.height)||!label(support?.object)))
     throw Error('Invalid supporting surface at '+id)
   check('camera','support',support?1:0,[1,1])
   if(!support)metrics.failedSupports++
   else{
     row.support={height:support.height,object:support.object}
     row.eye=dot(position,up)-support.height
     if(!finite(row.eye))throw Error('Invalid eye height')
     if(!t.eye||!t.eye[0])check('camera','aboveSupport',row.eye>0?1:0,[1,1])
     if(floor!==null){
       metrics.floorChecks++
       check(support.object,'floor',Math.abs(support.height-floor),[0,t.floor])
     }
     if(t.eye){
       metrics.heightChecks++
       check('camera','eye',row.eye,t.eye)
     }
   }
   for(const [index,{kind,pixel,direction}] of rays(view).entries()){
     const hit=scene.cast({origin:position.slice(),direction,near:t.near,far:t.far,id,
       kind,pixel:pixel.slice()})
     if(hit!==null&&(!label(hit?.object)||!finite(hit.distance)||hit.distance<t.near||
        hit.distance>t.far||typeof hit.blocked!=='boolean'))throw Error('Invalid ray hit at '+id)
     const n=metrics.rays[kind]
     n.tested++
     if(hit)n.hits++
     if(hit?.blocked)n.blocked++
     row.rays.push({kind,pixel,hit:hit?{object:hit.object,distance:hit.distance,blocked:hit.blocked}:null})
     if(!index&&t.requireCentre)check('camera','centreHit',hit?1:0,[1,1])
     check(hit?.object??'camera',kind+'Ray'+index,hit?.blocked?1:0,[0,0],
       {pixel,distance:hit?.distance??null})
   }
 }
 if(!metrics.segments)uncovered.push('Motion between observations')
 else uncovered.push('Motion outside straight sampled legs, including gaps at cuts and intervening view directions')
 if(metrics.floorChecks!==samples.length)uncovered.push('Reference floor missing or unsupported at one or more views')
 if(metrics.heightChecks!==samples.length)uncovered.push('Eye band missing or unsupported at one or more views')
 return {ok:firstFailure===null,metrics,firstFailure,uncovered,samples,rows}
}

// Return cached spatial checks only for the original observations. A changed
// pose or a different cut boundary requires a fresh set of scene queries.
export function clearanceScout({samples,rows,metrics}){
 const cuts=samples.filter(v=>v.frame&&(v.cut||metrics.mode==='sparse')).map(v=>v.frame)
 const same=(a,b)=>a?.frame===b?.frame&&a?.focal===b?.focal&&
   ['position','quaternion'].every(k=>vector(a?.[k],b[k].length)&&a[k].every((x,i)=>x===b[k][i]))
 const spatial=(view,previous)=>{
   const i=view.frame,expected=samples[i]
   if(!expected||!same(view,expected)||
      (i===0||expected.cut||metrics.mode==='sparse'?previous!=null:!same(previous,samples[i-1])))
     throw Error('Clearance observation or cut changed')
   return rows[i].probes
 }
 const track=samples.map(({frame,position,quaternion,focal})=>
   ({frame,position:position.slice(),quaternion:quaternion.slice(),focal}))
 return {samples:track,options:{cuts,spatial}}
}

// Test actual foreground blockers in a rectified source window. A null
// hit documents only a clear segment through the supplied candidate set.
// Unclassified samples count against both coverage and the safe interval.
export function checkReferencePatches({views,patches,scene}={}){
 if(!Array.isArray(views)||!views.length||!Array.isArray(patches)||!patches.length||
    typeof scene?.cast!=='function')throw Error('Supply rectified views, named patches and a synchronous cast')
 const samples=Array.from(views,snapshot),byId=new Map(samples.map(s=>[s.id,s]))
 if(byId.size!==samples.length)throw Error('Repeated view ID')
 let budget=0
 const fields=new Set(['id','view','rect','grid','near','far','blocked','minCoverage'])
 const seen=new Map(),jobs=Array.from(patches,(p,index)=>{
   const {id,view:which,rect,grid,near=0,far,blocked,minCoverage=1}=p??{}
   const view=byId.get(which)
   if(!view||Object.keys(p).some(key=>!fields.has(key))||!label(id)||!vector(rect,4)||!vector(grid,2)||
      !grid.every(n=>Number.isSafeInteger(n)&&n>0)||!vector(blocked,2)||
      blocked[0]<0||blocked[0]>blocked[1]||blocked[1]>1||
      !finite(near)||!finite(far)||near<0||far<=near||
      !finite(minCoverage)||minCoverage<=0||minCoverage>1)
     throw Error('Invalid patch at index '+index)
   const [l,t,r,b]=rect,[w,h]=view.viewport,[nx,ny]=grid
   if(l<0||r>w||t<0||b>h||r-l<nx||b-t<ny)throw Error('Invalid footprint for '+id)
   let set=seen.get(which)
   if(!set)seen.set(which,set=new Set())
   if(set.has(id))throw Error('Repeated patch '+id+' at '+which)
   set.add(id)
   budget+=nx*ny
   if(budget>1000000)throw Error('Excessive patch sampling')
   return {id,view,rect:rect.slice(),grid:grid.slice(),blocked:blocked.slice(),near,far,minCoverage}
 }).sort((a,b)=>a.view.frame-b.view.frame)
 const metrics={views:samples.length,observedViews:seen.size,patches:jobs.length,
   rays:0,blocked:0,unknown:0,passed:0,failed:0,uncertain:0}
 const unused=samples.filter(v=>!seen.has(v.id)).map(v=>v.id)
 const uncovered=['Unobserved pixels, object layers outside the query and geometry beyond the tested depth',
   'Independent camera accuracy, absolute scale and unsampled time']
 if(unused.length)uncovered.push('No patch at '+unused.join(', '))
 let firstFailure=null
 const rows=[]
 for(const {id,view,rect,grid,blocked,near,far,minCoverage} of jobs){
   const {frame,position,principal:[cx,cy],focal,quaternion}=view
   const [l,t,r,b]=rect,[nx,ny]=grid,count=nx*ny
   let hits=0,unknown=0,closest=null
   const sources=new Map()
   for(let y=0;y<ny;y++)for(let x=0;x<nx;x++){
     const u=l+(x+.5)*(r-l)/nx,v=t+(y+.5)*(b-t)/ny
     const direction=rotate(quaternion,[u-cx,cy-v,-focal])
     const h=scene.cast({id:view.id,patch:id,origin:position.slice(),direction,near,far,pixel:[u,v],kind:'reference'})
     if(h===null)continue
     if(h?.unknown===true&&Object.keys(h).length===1){unknown++;continue}
     if(!h||!label(h.object)||!finite(h.distance)||h.distance<near||h.distance>far||
        typeof h.blocked!=='boolean'||h.unknown!==undefined)throw Error('Invalid hit for '+id+' at '+view.id)
     if(!h.blocked)continue
     hits++
     sources.set(h.object,(sources.get(h.object)||0)+1)
     if(!closest||closest.distance>h.distance)closest={object:h.object,pixel:[u,v],distance:h.distance}
   }
   const tracked=count-unknown,coverage=tracked/count
   const interval=[hits/count,(hits+unknown)/count]
   const blockers=Array.from(sources,([object,rays])=>({object,rays})).sort((a,b)=>b.rays-a.rays)
   const status=interval[0]>blocked[1]||interval[1]<blocked[0]?'failed':
     coverage<minCoverage||interval[0]<blocked[0]||interval[1]>blocked[1]?'uncertain':'passed'
   metrics.rays+=count
   metrics.blocked+=hits
   metrics.unknown+=unknown
   metrics[status]++
   const row={frame,view:view.id,id,rect,grid,near,far,blocked,minCoverage,coverage,count,
     hits,unknown,fraction:tracked?hits/tracked:null,interval,blockers,closest,status}
   rows.push(row)
   if(status!=='passed')firstFailure??={frame,object:blockers[0]?.object??id,
     rule:status==='failed'?'referenceOcclusion':'referenceCoverage',
     range:[0,samples.length-1],before:frame?frame-1:null,after:frame+1<samples.length?frame+1:null,
     detail:{view:view.id,id,rect,grid,near,far,coverage,minCoverage,interval,limits:blocked,closest}}
 }
 if(metrics.unknown)uncovered.push('Unclassified ray samples')
 return {ok:firstFailure===null,metrics,rows,firstFailure,uncovered}
}
