// A small C1 residual field in diameter space. Work between known sections,
// preserving each section and its first derivative, including the apex.
// Model coordinates and offsets use the same length unit as the anchors.
const finite=Number.isFinite
const sizes=[0,5,3]
const count=sizes.reduce((a,b)=>a+b,0)
function basis(anchors,y) {
  const b=Array(count).fill(0)
  let first=0
  for(const [i,n] of sizes.entries()) {
    const y0=anchors[i][0],y1=anchors[i+1][0]
    if(y>y0&&y<y1&&n) {
      const u=(n+1)*(y-y0)/(y1-y0),j=Math.floor(u),t=u-j
      const add=(k,v)=>{if(k>0&&k<=n)b[first+k-1]+=v}
      // Cardinal cubic interpolation, clamped endpoint derivatives.
      add(j,(1+2*t)*(1-t)**2)
      add(j+1,t*t*(3-2*t))
      if(j>0) {
        add(j+1,.5*t*(1-t)**2)
        add(j-1,-.5*t*(1-t)**2)
      }
      if(j<n) {
        add(j+2,-.5*t*t*(1-t))
        add(j,.5*t*t*(1-t))
      }
      break
    }
    first+=n
  }
  return b
}
const dot=(a,b)=>a.reduce((s,n,i)=>s+n*b[i],0)
function check(anchors) {
  if(!Array.isArray(anchors)||anchors.length!==4||anchors.some((p,i)=>
    !Array.isArray(p)||p.length!==2||!p.every(finite)||p[1]<0||i&&p[0]<=anchors[i-1][0])||
    anchors[1][1]<=0)throw Error('Invalid loft anchors')
}

export function applyLoftCorrection(anchors,prior,field) {
  check(anchors)
  const c=field?.offsets
  const max=anchors[1][1]
  if(field?.method!=='clamped-cubic-v1'||!Array.isArray(c)||c.length!==count||
    !c.every(x=>finite(x)&&Math.abs(x)<=max*.04))throw Error('Invalid loft refinement')
  const at=y=>prior(y)+dot(c,basis(anchors,y))
  for(const i of [1,2]) {
    const a=anchors[i][0],b=anchors[i+1][0]
    let last=at(a)
    for(let k=1;k<=256;k++) {
      const v=at(a+(b-a)*k/256)
      if(v>last+1e-8||v< -1e-8||!finite(v))throw Error('Refinement reverses taper')
      last=v
    }
  }
  return at
}

// Each view supplies [height, desired diameter change] pairs on the same
// physical axis. Its total weight stays fixed regardless of sampling density.
export function fitLoftCorrection(anchors,prior,views) {
  check(anchors)
  if(!Array.isArray(views)||views.length<2||views.length>16)throw Error('Supply at least two calibration views')
  const A=Array.from({length:count},(_,i)=>Array.from({length:count+1},(_,j)=>i===j?.006:0))
  const largest=anchors[1][1]
  const total=views.reduce((s,v)=>s+v.weight,0)
  if(!finite(total)||!(total>0))throw Error('Invalid view weights')
  for(const {weight,rows} of views) {
    if(!(weight>0)||!finite(weight)||!Array.isArray(rows)||rows.length<3||rows.length>1024)throw Error('Invalid calibration view')
    for(const row of rows) {
      if(!Array.isArray(row)||row.length!==2||!row.every(finite)||row[0]<0||row[0]>anchors[3][0])throw Error('Invalid calibration row')
      const [y,delta]=row
      const b=basis(anchors,y)
      const w=weight/total/rows.length*Math.min(1,largest*.035/Math.max(1e-8,Math.abs(delta)))
      for(let i=0;i<count;i++) {
        for(let j=0;j<count;j++)A[i][j]+=w*b[i]*b[j]
        A[i][count]+=w*b[i]*delta
      }
    }
  }
  // Penalise bending relative to the original profile, separately on
  // either side of the upper section. Gentle ridge keeps the system SPD.
  let base=0
  for(const n of sizes) {
    for(let j=0;j<n;j++) {
      const d=Array(count).fill(0)
      d[base+j]=-2
      if(j)d[base+j-1]=1
      if(j<n-1)d[base+j+1]=1
      for(let a=0;a<count;a++)for(let b=0;b<count;b++)A[a][b]+=.0015*d[a]*d[b]
    }
    base+=n
  }
  for(let i=0;i<count;i++) {
    const p=A[i][i]
    for(let k=i;k<=count;k++)A[i][k]/=p
    for(let j=0;j<count;j++)if(j!==i) {
      const f=A[j][i]
      for(let k=i;k<=count;k++)A[j][k]-=f*A[i][k]
    }
  }
  const field={method:'clamped-cubic-v1',offsets:A.map(r=>Math.max(-.035*largest,Math.min(.035*largest,r[count])))}
  for(let k=0;k<12;k++) {
    try {applyLoftCorrection(anchors,prior,field);return field}
    catch(e) {
      if(e.message!=='Refinement reverses taper')throw e
      field.offsets=field.offsets.map(x=>.5*x)
    }
  }
  throw Error('Could not find a monotone loft refinement')
}
