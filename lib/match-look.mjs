// Display-referred color calibration. No replacement pixels, textures or poses.
import assert from 'node:assert/strict'
export const neutral=Object.freeze({gain:1,contrast:1,saturation:1,warmth:0,tint:0})
const halfRange={gain:.17,contrast:.13,saturation:.20,warmth:.077,tint:.045}
const Y=[.2126,.7152,.0722]
const round=x=>+x.toFixed(6)
export function matrix(settings){
 for(const key in neutral)assert(Number.isFinite(settings[key])&&Math.abs(settings[key]-neutral[key])<=halfRange[key]+1e-8,'Unsafe grade '+key)
 const {gain,contrast,saturation,warmth,tint}=settings
 const m=[]
 for(let i=0;i<3;i++){
  const g=contrast*gain*[1+warmth,1+tint,1-warmth][i]
  for(let j=0;j<3;j++)m.push(round(g*(Y[j]*(1-saturation)+(i===j?saturation:0))))
  m.push(0,round(.5*(1-contrast)))
 }
 return [...m,0,0,0,1,0]
}

const clamp=v=>Math.min(255,Math.max(0,Math.round(v)))
export function describe(rgb,grade=neutral){
 assert(rgb?.length>=90&&rgb.length%9===0,'Three RGB strips required')
 const m=matrix(grade),n=rgb.length/9
 const rows=[]
 let clipped=0
 for(let strip=0;strip<3;strip++){
  const bins=new Uint32Array(256)
  let light=0,warm=0,tint=0,chroma=0
  for(let j=strip*n*3;j<(strip+1)*n*3;j+=3){
   const x=rgb[j],y=rgb[j+1],z=rgb[j+2]
   const r=clamp(m[0]*x+m[1]*y+m[2]*z+255*m[4])
   const g=clamp(m[5]*x+m[6]*y+m[7]*z+255*m[9])
   const b=clamp(m[10]*x+m[11]*y+m[12]*z+255*m[14])
   const l=r*Y[0]+g*Y[1]+b*Y[2]
   bins[Math.round(l)]++
   light+=l;warm+=r-b;tint+=g-(r+b)*.5;chroma+=Math.max(r,g,b)-Math.min(r,g,b)
   if(Math.min(r,g,b)<2||Math.max(r,g,b)>253)clipped++
  }
  function q(p){
   let total=0
   for(let i=0;i<256;i++)if((total+=bins[i])>=p*n)return i
  }
  rows.push({light:round(light/n),p10:q(.1),p50:q(.5),p90:q(.9),
    warmth:round(warm/n),tint:round(tint/n),chroma:round(chroma/n)})
 }
 return {rows,clip:round(clipped/(3*n))}
}
function stripError(r,ref){
 return Object.keys(r).reduce((sum,k)=>sum+Math.abs(r[k]-ref[k]),0)/7
}
export function error(sample,reference){
 return round(sample.rows.reduce((sum,r,i)=>sum+stripError(r,reference.rows[i]),0)/3)
}
export function decide(before,after,reference){
 const old=error(before,reference),score=error(after,reference)
 if(before.clip>.25||reference.clip>.25)return 'source or photo has too much clipping'
 if(Math.max(...reference.rows.map(x=>x.p90))-Math.min(...reference.rows.map(x=>x.p10))<10)return 'low information photo'
 if(after.clip>before.clip+.008)return 'increased clipping'
 if(old-score<Math.max(.2,.02*old))return 'insufficient improvement'
 for(let i=0;i<3;i++){
  const r=before.rows[i],a=after.rows[i],target=reference.rows[i]
  if(stripError(a,target)>stripError(r,target)+3)return 'one horizontal band regressed'
  if(a.p90-a.p10<.8*(r.p90-r.p10)-2)return 'local contrast loss'
 }
 return 'accepted'
}
export function fit(rgb,reference){
 const before=describe(rgb)
 let settings={...neutral},predicted=before,best=error(before,reference),trials=1
 // Coarse-to-fine bounded coordinate search. Penalize large changes.
 for(const step of [1,.5,.25,.125]){
  for(const key in settings){
   const start=settings[key]
   for(const sign of [-1,1]){
    const next={...settings,[key]:round(start+sign*step*halfRange[key])}
    if(Math.abs(next[key]-neutral[key])>halfRange[key]+1e-8)continue
    trials++
    const sample=describe(rgb,next)
    if(decide(before,sample,reference)!=='accepted')continue
    const penalty=Object.keys(next).reduce((s,k)=>s+((next[k]-neutral[k])/halfRange[k])**2,0)*.14
    const value=error(sample,reference)+penalty
    if(value<best){settings=next;predicted=sample;best=value}
   }
  }
 }
 return {settings,predicted,trials}
}

export function applyLook(source,settings){
 const marker='<canvas id="world"></canvas>'
 assert(source.includes(marker)&&source.includes('id="district-data"')&&!source.includes('id="cw-match"'),'Use the original, ungraded dusk viewer')
 const svg='<svg aria-hidden="true" width="0" height="0" style="position:absolute"><defs><filter id="cw-match" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%"><feColorMatrix type="matrix" values="'+matrix(settings).join(' ')+'"/></filter></defs></svg>'
 const ui='<style>#world{filter:url(#cw-match)}body:has(#original-grade:checked) #world{filter:none}#compare-grade{display:block;padding:10px 16px;cursor:pointer;border-top:1px solid #fff3}</style>'
 const toggle='<label id="compare-grade"><input type="checkbox" id="original-grade"> Original colors</label>'
 return source.replace(marker,svg+ui+marker).replace('</details>',toggle+'</details>')
}
