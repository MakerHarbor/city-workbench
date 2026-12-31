import {assertFrameState,singleChange} from './render-review.mjs'

// Standalone so a renderer can execute this in an isolated inspection page.
// Packed RGB or RGBA, displayed RGB only. Rectangles use a top-left origin
// and exclusive right and bottom edges, even for bottom-up WebGL readback.
export function materialPixels(before,after,{width,height,roi=[0,0,width,height],bottomUp=false,threshold=3}){
  const size=width*height,channels=before?.length/size
  const bytes=x=>x instanceof Uint8Array||x instanceof Uint8ClampedArray
  if(![width,height,size].every(n=>Number.isSafeInteger(n)&&n>0)||
     !bytes(before)||!bytes(after)||before.length!==after.length||![3,4].includes(channels))
    throw TypeError('Expected matching packed RGB or RGBA frames')
  if(typeof bottomUp!=='boolean'||!Number.isInteger(threshold)||threshold<0||threshold>254)
    throw RangeError('Invalid scan order or RGB threshold')
  if(!Array.isArray(roi)||roi.length!==4)throw TypeError('Expected a pixel rectangle')
  const [left,top,right,bottom]=roi
  if(![left,top,right,bottom].every(Number.isSafeInteger)||left<0||left>=right||right>width||
     top<0||top>=bottom||bottom>height)throw RangeError('Invalid pixel rectangle')
  const pixels=(right-left)*(bottom-top)
  let overexposed=0,clipped=0,black=0,changed=0,different=0,peak=0,sum=0
  for(let y=top;y<bottom;y++){
    let i=((bottomUp?height-1-y:y)*width+left)*channels
    for(let x=left;x<right;x++,i+=channels){
      const max=Math.max(after[i],after[i+1],after[i+2])
      if(max>=254)clipped++
      if(Math.min(after[i],after[i+1],after[i+2])>=250)overexposed++
      if(max<=3)black++
      const d=Math.max(Math.abs(before[i]-after[i]),Math.abs(before[i+1]-after[i+1]),Math.abs(before[i+2]-after[i+2]))
      if(d)different++
      if(d>threshold)changed++
      peak=Math.max(peak,d)
      sum+=d
    }
  }
  return {pixels,changed,different,peak,meanMaxDelta:+(sum/pixels).toFixed(5),overexposed,clipped,black}
}

// Validate reduced measurements before accepting counts from a renderer.
const fields=['changed','different','overexposed','clipped','black']
function valid(s,n,threshold){
  if(s?.pixels!==n||!fields.every(k=>Number.isSafeInteger(s[k])&&s[k]>=0&&s[k]<=n)||
     s.changed>s.different||Math.max(s.clipped,s.overexposed)+s.black>n||
     !Number.isInteger(s.peak)||s.peak<0||s.peak>255||
     (s.peak>threshold)!==(s.changed>0)||(s.peak>0)!==(s.different>0))return false
  // The mean is rounded to five decimals. Each changed pixel contributes
  // at least threshold+1, and every other different pixel contributes 1..threshold.
  const small=s.different-s.changed
  const low=(s.changed*(threshold+1)+small)/n
  const high=(s.changed*s.peak+small*Math.min(s.peak,threshold))/n
  return Number.isFinite(s.meanMaxDelta)&&s.meanMaxDelta>=0&&s.meanMaxDelta<=s.peak&&
    s.meanMaxDelta>=low-.0000051&&s.meanMaxDelta<=high+.0000051
}
function contains(whole,part){
  return part.peak<=whole.peak&&whole.changed-part.changed<=whole.different-part.different&&
    fields.every(k=>part[k]<=whole[k]&&whole[k]-part[k]<=whole.pixels-part.pixels)
}
function consistentExposure(reference,observed){
  return ['overexposed','clipped','black'].every(k=>Math.abs(reference[k]-observed[k])<=observed.different)
}
// Display clipping proxies for these tests, not a radiometric measurement.
function safe(s,local=false){
  return s.overexposed/s.pixels<(local ? .08 : .025)&&s.clipped/s.pixels<(local ? .15 : .05)&&s.black/s.pixels<.35
}

// original / baseline are self-comparisons of the reference frame / ROI.
// global / local compare the reference against the one-variable control.
// restored compares the entire frame after resetting the measured parameter.
// Success is null. Failures are directly usable as reviewReport.firstFailure.
export function checkMaterialControl(row,{width,height,threshold=3,states,path='settings.value'}){
  const {frame,object,roi,negative,wholeMin,localMin,original,baseline,global,local,restored}=row
  if(!Number.isSafeInteger(frame)||frame<0||typeof object!=='string'||!object.trim()||
     typeof path!=='string'||!path.startsWith('settings.'))
    throw TypeError('Identify the frame and the material or lighting control')
  const fail=(rule,before,after)=>({object,rule,frame,range:[frame,frame],
    before:{frame,...before},after:{frame,...after}})
  const total=width*height
  if(![width,height,total].every(n=>Number.isSafeInteger(n)&&n>0)||
     !Number.isInteger(threshold)||threshold<0||threshold>254||
     !Array.isArray(roi)||roi.length!==4||![...roi].every(Number.isSafeInteger)||
     roi[0]<0||roi[0]>=roi[2]||roi[2]>width||roi[1]<0||roi[1]>=roi[3]||roi[3]>height||
     typeof negative!=='boolean'||![wholeMin,localMin].every(x=>Number.isFinite(x)&&(negative?x===0:x>0&&x<=1)))
    throw RangeError('Invalid control dimensions, region or response thresholds')
  const area=(roi[2]-roi[0])*(roi[3]-roi[1])
  if(![original,global,restored].every(s=>valid(s,total,threshold))||
     ![baseline,local].every(s=>valid(s,area,threshold))||
     original.different||baseline.different||!contains(original,baseline)||!contains(global,local)||
     !consistentExposure(original,global)||!consistentExposure(baseline,local)||!consistentExposure(original,restored))
    return fail('consistent pixel counts',{total,area},{valid:false})
  try{
    singleChange(states.before,states.muted,path)
    const reset=assertFrameState(states.before,states.restored,0)
    if(!reset.ok)return fail('restore original frame state',{fixed:true},{different:reset.different})
  }catch{
    const after={singleChange:false}
    try{after.different=assertFrameState(states.before,states.muted,0).different}catch{}
    return fail('fixed camera, exposure, light and traffic',{only:path},after)
  }
  if(!safe(original))return fail('baseline exposure',{acceptable:true},original)
  if(restored.different)return fail('exact RGB restoration',original,restored)
  if(!safe(baseline,true)||!safe(global)||!safe(local,true))
    return fail('display clipping',{global:original,local:baseline},{global,local})
  if(negative){
    // The response threshold applies only to a positive experiment. An
    // unrelated binding must never tint even one channel of the image.
    if(global.different)return fail('independent reflection control',original,global)
  }else if(global.changed<wholeMin*total||local.changed<localMin*area){
    return fail('whole-frame and local material response',{wholeMin,localMin,roi},{global,local})
  }
  return null
}

// Check an ordered collection against a plan declared outside the renderer.
// Each summary row stores restored.different as the numeric field restored.
// Validate the full measurements separately with checkMaterialControl.
export function checkMaterialCoverage(metrics,{width,height,threshold=3,expected}){
  const keys=['frame','view','object','negative','wholeMin','localMin']
  if(!Array.isArray(expected)||!expected.length||
     ![width,height,width*height*expected.length].every(n=>Number.isSafeInteger(n)&&n>0)||
     !Number.isInteger(threshold)||threshold<0||threshold>254)
    throw TypeError('Declare a nonempty material plan and valid image dimensions')
  const views=new Map()
  for(const row of expected){
    if(!Number.isSafeInteger(row.frame)||row.frame<0||typeof row.view!=='string'||!row.view.trim()||
       typeof row.object!=='string'||!row.object.trim()||typeof row.negative!=='boolean'||
       !Array.isArray(row.roi)||row.roi.length!==4||![...row.roi].every(Number.isSafeInteger)||
       ![row.wholeMin,row.localMin].every(x=>Number.isFinite(x)&&(row.negative?x===0:x>0&&x<=1))||
       views.has(row.frame)&&views.get(row.frame)!==row.view)throw TypeError('Invalid planned control')
    views.set(row.frame,row.view)
  }
  const tests=metrics?.tests,number=n=>Number.isSafeInteger(n)?n:null
  const required={frames:views.size,controls:expected.length,width,height,threshold,
    viewRestored:true,restoredPixels:expected.length*width*height}
  const actual={frames:number(metrics?.frames),controls:Array.isArray(tests)?tests.length:null,
    width:number(metrics?.width),height:number(metrics?.height),threshold:number(metrics?.threshold),
    viewRestored:metrics?.viewRestored===true,restoredPixels:number(metrics?.restoredPixels)}
  if(Object.keys(required).some(k=>required[k]!==actual[k]))
    return {frame:0,object:'material inspection',rule:'complete material coverage',range:[0,0],
      before:{frame:0,...required},after:{frame:0,...actual}}
  for(const [i,plan] of expected.entries()){
    const row=tests[i],{frame,object}=plan
    const different=keys.filter(k=>row?.[k]!==plan[k])
    if(!Array.isArray(row?.roi)||row.roi.length!==4||plan.roi.some((x,k)=>x!==row.roi[k]))different.push('roi')
    if(row?.restored!==0)different.push('restored')
    if(different.length)return {frame,object,rule:'planned material control',range:[frame,frame],
      before:{frame,index:i,view:plan.view,negative:plan.negative},after:{frame,different}}
  }
  return null
}
