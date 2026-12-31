// Calibrate a local level photograph from manually identified 3D controls.
// All lengths share one datum. This module never edits model or source data.
const turn = 2 * Math.PI
const wrap = x => x - turn * Math.floor((x + Math.PI) / turn)
const finite = Number.isFinite
const vector = (p, n) => Array.isArray(p) && p.length === n && Array.from(p).every(finite)
const mean = xs => xs.reduce((a,b) => a+b,0) / xs.length
const clamp = (x,a,b) => Math.min(b,Math.max(a,x))
function line(x,y) {
  const cx=mean(x),cy=mean(y)
  const variance=mean(x.map(a=>(a-cx)**2))
  if (!finite(variance) || variance<1e-12) throw Error('Controls need angular spread on both axes')
  const scale=mean(x.map((a,i)=>(a-cx)*(y[i]-cy)))/variance
  const offset=cy-scale*cx
  if (!(scale>0) || !finite(scale) || !finite(offset)) throw Error('Reversed or invalid photo axes')
  return {scale,offset}
}
function metrics(rows) {
  if (!rows.length) return {count:0,rmsPx:null,maxPx:null}
  return {count:rows.length,rmsPx:Math.sqrt(mean(rows.map(r=>r.errorPx**2))),
    maxPx:rows.reduce((m,r)=>Math.max(m,r.errorPx),0)}
}
function makeLens(input) {
  const {camera,projection='equirectangular',controls}=input
  const [east,north,z]=camera
  if(!['equirectangular','pinhole'].includes(projection))throw Error('Unknown projection')
  const bearing=([x,y])=>Math.atan2(north-y,x-east)
  const heading=projection==='pinhole'?input.headingRad:bearing(controls[0].point)
  if(!finite(heading))throw Error('Pinhole requires headingRad, clockwise from east')
  function rays(point) {
    const [x,y,h]=point,d=Math.hypot(x-east,y-north)
    if(!(d>0) || !finite(d))throw Error('Invalid camera-to-point distance')
    const az=wrap(bearing(point)-heading)
    const depth=d*Math.cos(az)
    if(projection==='pinhole' && !(depth>1e-6))throw Error('Point lies behind the lens')
    const horizontal=projection==='pinhole'?Math.tan(az):az
    const vertical=projection==='pinhole'?(z-h)/depth:Math.atan2(z-h,d)
    return {horizontal,vertical,d,depth}
  }
  const coords=controls.map(r=>rays(r.point))
  const u=line(coords.map(c=>c.horizontal),controls.map(c=>c.pixel[0]))
  const v=line(coords.map(c=>c.vertical),controls.map(c=>c.pixel[1]))
  function project(point){
    const r=rays(point)
    return [u.offset+u.scale*r.horizontal,v.offset+v.scale*r.vertical]
  }
  function invert(point,pixelY) {
    const r=rays(point)
    const y=(pixelY-v.offset)/v.scale
    if(projection==='equirectangular' && Math.abs(y)>=Math.PI/2)return null
    const h=z-(projection==='pinhole'?r.depth*y:r.d*Math.tan(y))
    return finite(h)?h:null
  }
  return {project,invert,calibration:{projection,camera:[...camera],headingRad:heading,u,v}}
}
export function fitPhoto(input) {
  const {width,height,camera,controls,checks=[],targets=[]}=input??{}
  if(![width,height].every(x=>Number.isSafeInteger(x)&&x>0)||!vector(camera,3))throw Error('Expected image size and finite [east,north,z] camera')
  if(!Array.isArray(controls)||controls.length<3||!Array.isArray(checks)||!Array.isArray(targets))throw Error('Expected at least three controls, plus arrays of checks and targets')
  const tolerancePx=input.tolerancePx??Math.max(2,.005*Math.hypot(width,height))
  if(!finite(tolerancePx)||tolerancePx<=0)throw Error('Expected positive tolerancePx')
  const ids=new Set(),locations=new Set(),pixels=new Set()
  for(const [phase,rows] of [['control',controls],['check',checks],['target',targets]]){
    for(const row of rows){
      if(typeof row?.id!=='string'||!row.id.trim()||ids.has(row.id))throw Error('Distinct point IDs required')
      if(!vector(row.point,3)||!vector(row.pixel,2))throw Error('Expected finite point and pixel for '+row.id)
      const [u,v]=row.pixel
      if(u<0||v<0||u>=width||v>=height)throw Error('Out-of-image pixel for '+row.id)
      if(row.occluded!==undefined&&typeof row.occluded!=='boolean')throw Error('occluded must be a boolean')
      if(row.occluded&&phase!=='target')throw Error('Occluded anchors cannot calibrate a photo')
      if(locations.has(row.point.join())||pixels.has(row.pixel.join()))throw Error('A photo point may only be used once')
      ids.add(row.id);locations.add(row.point.join());pixels.add(row.pixel.join())
    }
  }
  const lens=makeLens(input)
  function evaluate(row) {
    const predicted=lens.project(row.point)
    const deltaPx=predicted.map((p,i)=>p-row.pixel[i])
    const errorPx=Math.hypot(...deltaPx)
    if(!finite(errorPx))throw Error('Non-finite reprojection')
    return {id:row.id,pixel:[...row.pixel],predicted,deltaPx,errorPx}
  }
  const fitted=controls.map(evaluate),held=checks.map(evaluate)
  const training=metrics(fitted),validation=metrics(held)
  const issues=[]
  if(training.maxPx>tolerancePx)issues.push('controls-outside-tolerance')
  if(!held.length)issues.push('missing-independent-check')
  else if(validation.maxPx>tolerancePx)issues.push('check-outside-tolerance')
  const status=issues.length?'review':'passed'
  const guardPx=Math.max(tolerancePx,2*training.rmsPx,2*(validation.rmsPx??0))
  const anchors=fitted.concat(held)
  const [lo,hi]=anchors.reduce(([a,b],r)=>[Math.min(a,r.pixel[0]),Math.max(b,r.pixel[0])],[Infinity,-Infinity])
  const proposals=targets.map(row=>{
    const test=evaluate(row),reasons=[]
    const [x,y]=row.pixel
    const estimate=row.occluded?null:lens.invert(row.point,y)
    const bounded=[y+guardPx,y-guardPx].map(v=>row.occluded?null:lens.invert(row.point,v))
    if(status!=='passed')reasons.push('unverified-camera')
    if(row.occluded)reasons.push('occluded')
    if(row.source!=='placeholder')reasons.push('preserve-source')
    if(x<lo||x>hi)reasons.push('outside-control-span')
    if(Math.abs(test.deltaPx[0])>tolerancePx)reasons.push('horizontal-mismatch')
    if(!bounded.every(finite)||bounded[0]<=0||!finite(estimate))reasons.push('invalid-height')
    if(Math.abs(test.deltaPx[1])<=guardPx)reasons.push('within-uncertainty')
    return {...test,source:row.source??'unknown',referenceHeight:row.point[2],estimatedHeight:estimate,
      sensitivityRange:bounded,suggestedHeight:reasons.length?null:estimate,reasons}
  })
  const result={status,issues,calibration:lens.calibration,tolerancePx,guardPx,training,validation,controls:fitted,checks:held,targets:proposals}
  if(input.roof!==undefined){
    result.roof=estimateRoof(input,input.roof,result,lens)
    if(result.roof.status==='review'){
      result.status='review'
      result.issues.push('roof-needs-review')
      for(const row of result.targets) {
        row.suggestedHeight=null
        row.reasons.push('roof-needs-review')
      }
    }
  }
  return result
}

// Estimate a decorative roof envelope along its screen-facing axis, anchored
// to a surveyed maximum. The far side remains undetermined in a single image.
export function fitRoof(input,roof) {
  return estimateRoof(input,roof,fitPhoto({...input,roof:undefined}),makeLens(input))
}
function estimateRoof(input,roof,fit,lens) {
  if(!roof||typeof roof.id!=='string'||!roof.id.trim())throw Error('Expected roof ID')
  const {ring,top,samples,checks=[]}=roof
  if(!Array.isArray(ring)||ring.length<3||!ring.every(p=>vector(p,2))||!(top>0&&finite(top)))throw Error('Expected XY footprint and positive top')
  if(!Array.isArray(samples)||samples.length<2||!Array.isArray(checks))throw Error('Expected ordered roof samples')
  const outline=ring.at(-1)[0]===ring[0][0]&&ring.at(-1)[1]===ring[0][1]?ring.slice(0,-1):ring
  const x=mean(outline.map(p=>p[0]))-input.camera[0],y=mean(outline.map(p=>p[1]))-input.camera[1]
  const dist=Math.hypot(x,y)
  if(!dist)throw Error('Invalid camera-to-ring distance')
  const axis=[y/dist,-x/dist]
  const order=outline.map(p=>({point:p,t:p[0]*axis[0]+p[1]*axis[1]})).sort((a,b)=>a.t-b.t)
  const left=order[0],right=order.at(-1),span=right.t-left.t
  if(!(span>0&&finite(span)))throw Error('Zero or non-finite footprint extent')
  if(outline.some(([u,v])=>(u-input.camera[0])*x+(v-input.camera[1])*y<=0))throw Error('Roof spans the camera')
  const usedPixels=new Set([...fit.controls,...fit.checks].map(r=>r.pixel.join()))
  const xs=new Set()
  for(const p of [...samples,...checks]){
    if(!vector(p,2)||p[0]<0||p[1]<0||p[0]>=input.width||p[1]>=input.height||xs.has(p[0])||usedPixels.has(p.join()))throw Error('Distinct, visible roof samples required')
    xs.add(p[0])
  }
  if(samples.some((p,i)=>i&&p[0]<=samples[i-1][0]))throw Error('Roof samples must run left to right')
  const a=samples[0][0],b=samples.at(-1)[0]
  if(checks.some(([u])=>u<=a||u>=b))throw Error('Checks must lie inside roof extent')
  const pos=(q,h)=>[...left.point.map((c,i)=>c+q*(right.point[i]-c)),h]
  if(lens.project(pos(0,top))[0]>=lens.project(pos(1,top))[0])throw Error('Roof crosses the panorama seam')
  function sampleQ(u){
    const w=(u-a)/(b-a)
    // Use local observed edges for registration. Invert the non-linear
    // projected x along the footprint diagonal rather than assuming ortho.
    const low=lens.project(pos(0,top))[0],high=lens.project(pos(1,top))[0]
    let l=0,r=1
    for(let i=0;i<37;i++){
      const mid=(l+r)*.5
      if(lens.project(pos(mid,top))[0]<low+(high-low)*w)l=mid
      else r=mid
    }
    return u===a?0:u===b?1:(l+r)*.5
  }
  const raw=samples.map(([u,v])=>{
    const q=sampleQ(u),h=lens.invert(pos(q,top),v)
    if(!finite(h)||h<=0)throw Error('Unphysical roof height')
    return [q,h]
  })
  const max=raw.reduce((m,p)=>Math.max(m,p[1]),0)
  const profile=raw.map(([q,h])=>[q,clamp(h+top-max,0,top)])
  const residual=([u,v])=>{
    const q=sampleQ(u)
    const i=Math.max(1,profile.findIndex(p=>p[0]>=q))
    const [q1,h1]=profile[i-1],[q2,h2]=profile[i]
    const h=h1+(h2-h1)*(q-q1)/(q2-q1)
    const before=lens.project(pos(q,top)),after=lens.project(pos(q,h))
    return {u,v,q,predictedX:before[0],beforeY:before[1],afterY:after[1],beforePx:before[1]-v,afterPx:after[1]-v}
  }
  const measure=points=>{
    const rows=points.map(residual)
    const rms=k=>rows.length?Math.sqrt(mean(rows.map(p=>p[k]**2))):null
    return {n:rows.length,beforeRmsPx:rms('beforePx'),afterRmsPx:rms('afterPx'),rows}
  }
  const training=measure(samples),validation=measure(checks)
  const edgeErrorPx=Math.max(Math.abs(training.rows[0].predictedX-a),Math.abs(training.rows.at(-1).predictedX-b))
  const issues=[...fit.issues]
  if(edgeErrorPx>fit.tolerancePx)issues.push('footprint-mismatch')
  if(b-a<4*fit.tolerancePx)issues.push('narrow-silhouette')
  if(!validation.n||validation.afterRmsPx>=validation.beforeRmsPx||validation.afterRmsPx>fit.tolerancePx)issues.push('roof-check-failed')
  if(training.afterRmsPx>fit.tolerancePx||profile.some(p=>p[1]<=0))issues.push('roof-fit-failed')
  return {id:roof.id,top,status:issues.length?'review':'passed',issues,axis,minProjection:left.t,span,
    profile,edgeErrorPx,topAdjustment:top-max,training,validation}
}
