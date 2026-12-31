// Test camera sight lines against district shells. The subject is a group,
// so only other buildings count as intervening geometry.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {stageDusk,cameraMatrices} from '../lib/dusk.mjs'

function block([top,p,,id,tags,lens]){
 let k=0
 const rings=lens.map(n=>p.slice(k,k+=n))
 const edges=rings.flatMap(r=>r.map((a,i)=>[a,r[(i+1)%r.length]]))
 const x=p.map(q=>q[0]),y=p.map(q=>q[1])
 return {top,base:tags.min_height,id,edges,outer:rings[0],bounds:[Math.min(...x),Math.max(...x),Math.min(...y),Math.max(...y)]}
}
function spans(x,y,u,v,b){
 const [x0,x1,y0,y1]=b.bounds
 if(x0>Math.max(x,u)||x1<Math.min(x,u)||y0>Math.max(y,v)||y1<Math.min(y,v))return []
 const dx=u-x,dy=v-y,cuts=[0,1],result=[]
 for(const [[a,c],[e,f]] of b.edges){
  const den=dx*(f-c)-dy*(e-a)
  if(Math.abs(den)<1e-10)continue
  const t=((a-x)*(f-c)-(c-y)*(e-a))/den
  const s=((a-x)*dy-(c-y)*dx)/den
  if(t>0&&t<1&&s>=0&&s<=1)cuts.push(t)
 }
 cuts.sort((a,b)=>a-b)
 for(let j=1;j<cuts.length;j++){
  const lo=cuts[j-1],hi=cuts[j]
  if(hi-lo<1e-8)continue
  const X=x+dx*(lo+hi)/2,Y=y+dy*(lo+hi)/2
  let inBlock=false
  for(const [[a,c],[e,f]] of b.edges)if((c>Y)!==(f>Y)&&X<a+(e-a)*(Y-c)/(f-c))inBlock=!inBlock
  if(inBlock)result.push({lo,hi,block:b})
 }
 return result
}
function probes(subject,others,eye){
 const rays=[]
 const p=subject.outer
 const arc=p.map(([x,y],i)=>Math.hypot(x-p[(i+1)%p.length][0],y-p[(i+1)%p.length][1]))
 const length=arc.reduce((s,x)=>s+x,0)
 for(let i=0;i<24;i++){
  let d=(i+.5)*length/24,k=0
  while(k<arc.length-1&&d>=arc[k])d-=arc[k++]
  const [x,y]=p[k],[a,b]=p[(k+1)%p.length]
  const X=x+(a-x)*d/arc[k],Y=y+(b-y)*d/arc[k]
  const obstacles=others.flatMap(o=>spans(eye[0],-eye[2],X,Y,o)).sort((a,b)=>a.lo-b.lo)
  for(let j=0;j<10;j++)rays.push({X,Z:-Y,H:subject.base+(subject.top-subject.base)*(j+.5)/10,obstacles})
 }
 return {id:subject.id,rays}
}
function evaluate(camera,groups,aspect){
 const [{matrix:m}]=cameraMatrices([camera],aspect)
 const hits=new Map(),h=camera.eye[1]
 let clear=0,off=0,total=0
 const targets=groups.map(({id,rays})=>{
  let visible=0
  for(const {X,Z,H,obstacles} of rays){
   total++
   const axis=i=>X*m[i]+H*m[i+4]+Z*m[i+8]+m[i+12]
   if(axis(3)<=0||Math.max(Math.abs(axis(0)),Math.abs(axis(1)),Math.abs(axis(2)))>axis(3)){off++;continue}
   const hit=obstacles.find(({lo,hi,block})=>{
    const y=h+(H-h)*lo,z=h+(H-h)*hi
    return Math.min(y,z)<=block.top&&Math.max(y,z)>=block.base
   })
   if(hit)hits.set(hit.block.id,(hits.get(hit.block.id)||0)+1)
   else{visible++;clear++}
  }
  return {id,visible,total:rays.length}
 })
 return {clear,total,off,blocked:total-off-clear,targets,blockers:Array.from(hits,([id,rays])=>({id,rays})).sort((a,b)=>b.rays-a.rays)}
}
export function clearView(district,look,{shot,ids,assume=0,maxLift=150}){
 if(district.coordinates!=='local-m')throw Error('Use local-m GeoJSON')
 if(!Number.isInteger(shot)||!look.cameras?.[shot])throw Error('Choose a valid zero-based shot')
 if(!Number.isInteger(maxLift)||maxLift<0||maxLift>500)throw Error('Lift limit must be 0–500 metres')
 if(!ids?.length||ids.length>24||new Set(ids).size!==ids.length)throw Error('Select 1 to 24 distinct building IDs')
 const original=look.cameras[shot],aspect=(look.width??320)/(look.height??180)
 const {stage,report:source}=stageDusk(district,{assume,look:{cameras:[original],width:128,height:72}})
 const blocks=stage.context.map(block),others=blocks.filter(b=>!ids.includes(b.id))
 const groups=ids.map(id=>{
  const b=blocks.find(b=>b.id===id)
  if(!b)throw Error('Missing building '+id)
  return probes(b,others,original.eye)
 })
 const before=evaluate(original,groups,aspect)
 const accept=v=>v.off<=before.off&&v.clear>=v.total*.90&&v.targets.every((t,i)=>t.visible>=Math.max(before.targets[i].visible,t.total*.8))
 let after=before,lift=0,decision=accept(before)?'already-clear':'declined'
 const cameras=structuredClone(look)
 if(decision==='declined'&&before.blocked>0){
  for(let dy=1;dy<=maxLift;dy++){
   const eye=original.eye.slice();eye[1]+=dy
   const proposed={...original,eye}
   const current=evaluate(proposed,groups,aspect)
   if(!accept(current)||current.clear<=before.clear)continue
   after=current;lift=dy;decision='raised';cameras.cameras[shot]=proposed;break
  }
 }
 return {cameras,report:{shot,ids,decision,lift,maxLift,before,after,original,proposed:cameras.cameras[shot],
  assumedHeight:assume,heights:source.counts.core,excluded:source.issues.length,credit:look.credit,
  measure:'24 perimeter positions x 10 heights per target. External opaque building shells only. Off-screen samples are not clear.'}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [district,look,...opts]=process.argv.slice(2),v={}
 for(let i=0;i<opts.length;i+=2){
  const k=opts[i]
  if(!['--out','--shot','--ids','--assume-height','--max-lift'].includes(k)||!opts[i+1]||k in v)throw Error('Check '+k)
  v[k]=opts[i+1]
 }
 const read=p=>JSON.parse(readFileSync(p))
 const result=clearView(read(district),read(look),{shot:Number(v['--shot']),ids:v['--ids']?.split(','),assume:Number(v['--assume-height']??0),maxLift:Number(v['--max-lift']??150)})
 const out=resolve(v['--out'])
 mkdirSync(out)
 for(const [name,data] of Object.entries(result))writeFileSync(join(out,name+'.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'})
 console.log(JSON.stringify(result.report))
}
