// A two-bay panel registered to a vertical metric wall. World axes and
// camera matrices are supplied by the caller. No renderer or network I/O.
// The target is frozen separately from the observations. In particular,
// do not derive a new target from each measured panel centre.
const valid=(p,n)=>Array.isArray(p)&&p.length===n&&p.every(Number.isFinite)
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0)
const minus=(a,b)=>a.map((x,i)=>x-b[i])
const norm=v=>Math.hypot(...v)
const axis=v=>valid(v,3)&&Math.abs(norm(v)-1)<1e-6
const indices=[[0,0],[2,0],[2,1],[0,1],[1,0],[1,1]]
const pair=v=>Number.isSafeInteger(v)&&v>=0
const limits={planeM:.003,inPlaneM:.004,projectionPx:.5,driftM:.002,driftPx:.35,
  missingFraction:.08,spillFraction:.01}

// Column is the left boundary in the source's increasing bay coordinate.
// Rings are lower left, lower right, upper right, upper left, then the two
// centre mullion endpoints. The last two catch a displaced central joint.
export function panelTarget(grid){
  const {origin,along,up,column,row,pitch,rise}=grid
  if(!valid(origin,3)||![along,up].every(axis)||Math.abs(dot(along,up))>1e-6||
     ![row,column].every(pair)||![pitch,rise].every(v=>Number.isFinite(v)&&v>0))
    throw Error('Invalid wall frame or panel interval')
  const normal=up.map((_,i)=>up[(i+1)%3]*along[(i+2)%3]-up[(i+2)%3]*along[(i+1)%3])
  const uv=indices.map(([x,y])=>[column+x,row+y])
  const points=uv.map(([u,v])=>origin.map((x,i)=>x+u*pitch*along[i]+v*rise*up[i]))
  if(!points.every(p=>valid(p,3)))throw Error('Non-finite wall target')
  return {points,normal,uv}
}

// The live wall may span many columns on one triangle or be clipped into
// several triangles. Invert the actual interpolants, never the design frame.
// Vertex payload [x,y,z,bay,row] uses absolute (not fractional) bay numbers.
export function panelFromWall(triangles,uv){
  if(!Array.isArray(triangles)||!triangles.length||
     !triangles.every(t=>Array.isArray(t)&&t.length===3&&t.every(p=>valid(p,5)))||
     !Array.isArray(uv)||!uv.length||!uv.every(v=>valid(v,2)))throw Error('Invalid registered wall triangles')
  return uv.map(([u,v])=>{
    let hit
    for(const [a,b,c] of triangles){
      const x=u-a[3],y=v-a[4],dx=b[3]-a[3],dy=b[4]-a[4],ex=c[3]-a[3],ey=c[4]-a[4]
      const det=dx*ey-dy*ex
      if(Math.abs(det)<1e-12)continue
      const i=(x*ey-y*ex)/det,j=(dx*y-dy*x)/det
      if(Math.min(i,j,1-i-j)<-1e-6)continue
      const p=a.slice(0,3).map((n,k)=>n+(b[k]-n)*i+(c[k]-n)*j)
      if(!valid(p,3)||(hit&&norm(minus(p,hit))>.0001))throw Error('Ambiguous wall sample')
      hit=p
    }
    if(!hit)throw Error('Missing wall sample at '+[u,v].join(','))
    return hit
  })
}

// Three.js / WebGL column-major view-projection matrix. Screen origin is
// top left. Reject clipped depth even if the XY projection looks plausible.
export function projectPanel(points,matrix,viewport){
  if(!valid(matrix,16)||!valid(viewport,2)||!viewport.every(n=>pair(n)&&n>0)||
    !Array.isArray(points)||!points.every(p=>valid(p,3)))throw Error('Invalid panel projection')
  return points.map(([x,y,z])=>{
    const q=i=>matrix[i]*x+matrix[i+4]*y+matrix[i+8]*z+matrix[i+12]
    const w=q(3)
    if(!(w>1e-9&&Math.abs(q(2))<=w))return null
    const p=[(.5+.5*q(0)/w)*viewport[0],(.5-.5*q(1)/w)*viewport[1]]
    return valid(p,2)?p:null
  })
}

// The inclusive locked interval is authored independently of pose data, so
// an early lift cannot turn itself into an allowed motion. Outside it no
// stationary constraint is applied. The caller audits the intended move.
export function checkPanel({object,grid,frames,locked,thresholds={},requireVisibility=false}){
  if(typeof object!=='string'||!object.trim()||!Array.isArray(frames)||!frames.length||
    !valid(locked,2)||!locked.every(pair)||locked[1]<locked[0]||locked[1]-locked[0]>1000000)
    throw Error('Expected an object and an inclusive panel interval')
  const max={...limits}
  for(const [k,v] of Object.entries(thresholds)){
    if(!Object.hasOwn(max,k)||!Number.isFinite(v)||v<0||(k.endsWith('Fraction')&&v>1))
      throw Error('Invalid panel limit '+k)
    max[k]=v
  }
  const {normal,points:target}=panelTarget(grid),n=target.length
  const result={object,locked:[...locked],pass:true,checked:0,projected:0,visibilityFrames:0,
    measuredPixels:0,observedPixels:0,preRoll:0,afterLock:0,max:{},limits:max,
    failures:{},firstIssue:null,uncovered:[]}
  const fail=(frame,rule,range,before,after,sample)=>{
    const issue={frame,object,rule,range,before,after}
    if(sample!==undefined)issue.sample=sample
    result.pass=false
    result.firstIssue??=issue
    const item=result.failures[rule]??={frames:0,first:issue}
    item.frames++
  }
  const record=(id,rule,errors)=>{
    const after=Math.max(...errors)
    result.max[rule]=Math.max(result.max[rule]??0,after)
    if(after>max[rule])fail(id,rule,[0,max[rule]],0,after,errors.length===1?undefined:errors.indexOf(after))
  }
  const byId=new Map()
  let last=-1
  for(const f of frames){
    if(!pair(f?.frame)||f.frame<=last)throw Error('Expected unique increasing panel frames')
    last=f.frame
    if(last<locked[0])result.preRoll++
    else if(last>locked[1])result.afterLock++
    else byId.set(last,f)
  }
  let previous,priorPixels
  for(let id=locked[0];id<=locked[1];id++){
    const f=byId.get(id)
    if(!f||!Array.isArray(f.points)||f.points.length!==n||!f.points.every(p=>valid(p,3))){
      fail(id,'samples',[n,n],n,f?.points?.length??0)
      previous=priorPixels=null
      continue
    }
    result.checked++
    const error=f.points.map((p,i)=>minus(p,target[i]))
    record(id,'planeM',error.map(e=>Math.abs(dot(normal,e))))
    record(id,'inPlaneM',error.map(e=>Math.hypot(dot(e,grid.along),dot(e,grid.up))))
    if(previous)record(id,'driftM',error.map((v,i)=>norm(minus(v,previous[i]))))
    previous=error
    const expected=projectPanel(target,f.matrix,f.viewport)
    const actual=f.screen??projectPanel(f.points,f.matrix,f.viewport)
    const inside=p=>valid(p,2)&&p.every((x,i)=>x>=0&&x<f.viewport[i])
    if(!expected.every(inside)||!Array.isArray(actual)||actual.length!==n||!actual.every(inside)){
      fail(id,'frustum',[n,n],expected.filter(inside).length,Array.isArray(actual)?actual.filter(inside).length:0)
      priorPixels=null
    }else{
      result.projected++
      const residual=actual.map((p,i)=>minus(p,expected[i]))
      record(id,'projectionPx',residual.map(norm))
      // Motion of the camera is not panel drift. Compare residuals after
      // independently reprojecting the same reference on each frame.
      if(priorPixels)record(id,'driftPx',residual.map((v,i)=>norm(minus(v,priorPixels[i]))))
      priorPixels=residual
    }
    const vis=f.visibility
    if(!vis&&!requireVisibility)continue
    if(!vis||![vis.tested,vis.visible,vis.spill].every(pair)||vis.tested<1||vis.visible>vis.tested){
      fail(id,'visibilitySample',[1,null],1,vis?.tested??0)
      continue
    }
    result.visibilityFrames++
    result.measuredPixels+=vis.tested
    result.observedPixels+=vis.visible
    record(id,'missingFraction',[(vis.tested-vis.visible)/vis.tested])
    record(id,'spillFraction',[vis.spill/vis.tested])
  }
  const expectedCount=locked[1]-locked[0]+1
  if(result.checked<expectedCount)result.uncovered.push('missing or invalid metric samples')
  if(result.projected<expectedCount)result.uncovered.push('missing or clipped projected samples')
  if(result.visibilityFrames<expectedCount)result.uncovered.push('visibility not measured on every locked frame')
  return result
}
