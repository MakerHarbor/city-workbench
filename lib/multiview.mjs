// Independent cameras, frozen scanlines, separate regression and holdout scores.
import {checkProfile} from './profile-check.mjs'
const finite=Number.isFinite
const vec=(p,n)=>Array.isArray(p)&&p.length===n&&p.every(finite)
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0)
const scale=(a,n)=>a.map(v=>v*n)
const sub=(a,b)=>a.map((v,i)=>v-b[i])
const unit=a=>{const n=Math.hypot(...a);if(n<1e-8||!finite(n))throw Error('Degenerate camera axis');return scale(a,1/n)}
const cross=([x,y,z],[u,v,w])=>[y*w-z*v,z*u-x*w,x*v-y*u]
const round=x=>Math.round(x*1e6)/1e6
const dimensions=(w,h)=>[w,h].every(n=>Number.isInteger(n)&&n>0&&n<=100000)
function matrix(rows,origin){
 const m=[]
 for(let i=0;i<3;i++)for(const r of rows)m.push(r[i])
 for(const r of rows)m.push((r[3]??0)-dot(origin,r))
 if(!m.every(finite))throw Error('Non-finite camera')
 return m
}
function project(m,p,w,h){
 const q=[0,1,2,3].map(i=>p[0]*m[i]+p[1]*m[i+4]+p[2]*m[i+8]+m[i+12])
 if(!(q[3]>0)||Math.abs(q[2])>q[3])throw Error('Camera depth excludes reference')
 return [w*.5*(1+q[0]/q[3]),h*.5*(1-q[1]/q[3])]
}
// The vertical control segment fixes orientation. With EXIF intrinsics and
// metric eye position, segment length in the image remains a diagnostic.
// On rectified photos only, use the known vertical height to set pixel scale.
export function axisCamera({width,height,eye,base,tip,basePx,tipPx,mode='pinhole',focalPx,near=.1,far=32000}={}){
 if(!dimensions(width,height)||![eye,base,tip].every(p=>vec(p,3))||![tipPx,basePx].every(p=>vec(p,2))||
    !finite(far)||!finite(near)||near<=0||far<=near||!['pinhole','rectified'].includes(mode))
   throw Error('Invalid axis camera controls')
 const axis=sub(tip,base),vertical=unit(axis),pixelAxis=sub(tipPx,basePx),[dx,dy]=unit(pixelAxis)
 let m
 if(mode==='rectified'){
   const right=unit(cross(sub(base,eye),vertical)),forward=cross(vertical,right)
   const k=Math.hypot(...pixelAxis)/Math.hypot(...axis)
   const a=vertical.map((v,i)=>(v*dx-right[i]*dy)*k*2/width)
   const b=vertical.map((v,i)=>-(v*dy+right[i]*dx)*k*2/height)
   m=matrix([[...a,2*basePx[0]/width-1],[...b,1-2*basePx[1]/height],scale(forward,1/far),[0,0,0,1]],base)
 }else{
   if(!finite(focalPx)||focalPx<=0)throw Error('Expected focal length in pixels')
   const ray=([x,y])=>unit([x-width/2,height/2-y,-focalPx])
   function frame(up,forward){
     const right=unit(cross(forward,up))
     return [right,cross(right,forward),forward]
   }
   const world=frame(vertical,unit(sub(tip,eye)))
   const image=frame(scale(ray(basePx),-1),ray(tipPx))
   const [x,y,z]=[0,1,2].map(i=>[0,1,2].map(j=>world.reduce((s,v,k)=>s+v[j]*image[k][i],0)))
   m=matrix([scale(x,2*focalPx/width),scale(y,2*focalPx/height),
     [...scale(z,-(far+near)/(far-near)),-2*near*far/(far-near)],scale(z,-1)],eye)
 }
 const projectedBase=project(m,base,width,height),projectedTip=project(m,tip,width,height)
 return {mode,matrix:m,projectedBase,projectedTip,baseResidualPx:round(Math.hypot(...sub(projectedBase,basePx))),
    baseUsedForScale:mode==='rectified'}
}

export function checkMultiview({before,after,owner,views,tolerancePx=0,trainingHashes=[]}={}){
 if(!Array.isArray(views)||!views.length||views.length>64)throw Error('Supply 1 to 64 views')
 const hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/i.test(s)
 if(!Array.isArray(trainingHashes)||!trainingHashes.every(hash))throw Error('Invalid training hashes')
 const ids=new Set(),seen=new Set(trainingHashes.map(s=>s.toLowerCase()))
 const results=views.map(v=>{
   if(!v||typeof v.id!=='string'||!v.id.trim()||ids.has(v.id)||!['regression','holdout'].includes(v.role))
     throw Error('Use independent view IDs and regression or holdout roles')
   ids.add(v.id)
   if(v.sourceSha256!==undefined){
     if(!hash(v.sourceSha256)||seen.has(v.sourceSha256.toLowerCase()))throw Error('Repeated or invalid source photo')
     seen.add(v.sourceSha256.toLowerCase())
   }else if(trainingHashes.length)throw Error('Missing source digest')
   if(v.owner&&owner&&v.owner!==owner)throw Error('Mismatched view owner')
   const {width,height,matrix,observations}=v
   const score=checkProfile({width,height,matrix,observations,owner:owner??v.owner,before,after,tolerancePx})
   return {id:v.id,role:v.role,...(v.sourceSha256?{sourceSha256:v.sourceSha256}:{}),...score}
 })
 if(new Set(results.map(r=>r.owner)).size!==1)throw Error('Mixed structure owners')
 function summarize(role){
   const rows=results.filter(v=>v.role===role)
   const total=k=>rows.reduce((s,r)=>s+r[k],0)
   const mean=k=>rows.length?round(rows.reduce((s,r)=>s+r[k].meanAbsolutePx,0)/rows.length):null
   return {views:rows.length,observed:total('observed'),improved:total('improved'),regressed:total('regressed'),
     unchanged:total('unchanged'),beforePx:mean('before'),afterPx:mean('after')}
 }
 return {owner:results[0].owner,averaging:'equal weight per view within each role',views:results,
    summary:{regression:summarize('regression'),holdout:summarize('holdout')}}
}

// Descriptive sRGB image-space statistics. Compare only matched, equally
// exposed shots. They are not radiance readings or a realism score.
export function appearanceBands({width,height,data,channels=3,sections}={}){
 if(!dimensions(width,height)||![3,4].includes(channels)||!ArrayBuffer.isView(data)||
    data.BYTES_PER_ELEMENT!==1||data.length!==width*height*channels||!Array.isArray(sections)||!sections.length)
   throw Error('Expected RGB pixels and visible sections')
 const samples=[],colors=[0,0,0]
 for(const {y,leftPx,rightPx} of sections){
   if(![y,leftPx,rightPx].every(finite)||Math.round(y)<0||Math.round(y)>=height||
      leftPx<0||rightPx>=width||rightPx-leftPx<8)throw Error('Invalid appearance section')
   const margin=.06*(rightPx-leftPx)
   for(let x=Math.ceil(leftPx+margin);x<=Math.floor(rightPx-margin);x++){
     const i=(Math.round(y)*width+x)*channels
     samples.push(.2126*data[i]+.7152*data[i+1]+.0722*data[i+2])
     for(let c=0;c<3;c++)colors[c]+=data[i+c]
   }
 }
 samples.sort((a,b)=>a-b)
 const q=f=>round(samples[Math.floor(f*(samples.length-1))])
 return {pixels:samples.length,meanRGB:colors.map(s=>round(s/samples.length)),lumaP10:q(.1),lumaP50:q(.5),lumaP90:q(.9)}
}
