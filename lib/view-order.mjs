// Construct a delivery-independent seek plan. Render each step, compare
// only the nominated frames. Neighbourhoods never cross an intentional cut.
export function viewOrder({frames,selected,all=false,warmup=2,cuts=[]}){
 if(!Number.isSafeInteger(frames)||frames<1||frames>1e6||
    !Number.isSafeInteger(warmup)||warmup<0||warmup>32||typeof all!=='boolean')throw RangeError('Invalid frame range')
 const index=i=>Number.isSafeInteger(i)&&i>=0&&i<frames
 if(!Array.isArray(selected)||!selected.length||!Array.isArray(cuts)||
    !Array.from(selected).every(index)||!Array.from(cuts).every(i=>index(i)&&i>0))throw RangeError('Invalid sample or cut')
 const cutSet=new Set(cuts)
 const picks=Array.from(new Set(selected)).sort((a,b)=>a-b)
 const direct=[]
 for(let i=0,j=picks.length-1;i<=j;i++,j--){
   direct.push(picks[i]);if(i!==j)direct.push(picks[j])
 }
 const sweep=sign=>{
   if(all)return Array.from({length:frames},(_,i)=>sign>0?i:frames-1-i)
   const out=new Set()
   for(const f of picks){
     out.add(f)
     for(let d=1;d<=warmup;d++){
       const n=f-d*sign
       if(!index(n)||cutSet.has(sign>0?n+1:n))break
       out.add(n)
     }
   }
   return [...out].sort((a,b)=>sign*(a-b))
 }
 return {picks,direct,forward:sweep(1),reverse:sweep(-1),return:picks.slice(),
   adjacent:picks.filter((f,i)=>i&&picks[i-1]===f-1&&!cutSet.has(f)).map(f=>[f-1,f])}
}

// For diagnostics only. Camera movement often changes this metric by design.
export function compareSurfaces(metrics,limits){
 const values=[metrics?.ssim,metrics?.deltaE00?.p95,metrics?.worst?.deltaE00?.mean,metrics?.worst?.ssim?.value]
 const bounds=[limits?.minSSIM,limits?.maxP95,limits?.maxTileMean,limits?.minTileSSIM]
 const valid=([ssim,p95,local,low])=>ssim>=-1&&ssim<=1&&low>=-1&&low<=1&&p95>=0&&local>=0
 if(![...values,...bounds].every(Number.isFinite)||!valid(values)||!valid(bounds))
   throw Error('Supply finite surface measurements and explicit limits')
 const rules=['ssim','colourP95','localColour','localStructure']
 const verified=metrics.callerVerified?.camera===true&&metrics.callerVerified?.exposure===true
 const failed=rules.filter((name,i)=>[0,3].includes(i)?values[i]<bounds[i]:values[i]>bounds[i])
 if(!verified)failed.unshift('unverifiedCapture')
 return {ok:!failed.length,failed}
}
