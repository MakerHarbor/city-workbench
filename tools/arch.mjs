// A tiny, original, Y-up steel pavilion to test the offline GLB handoff.
import {writeFileSync} from 'node:fs'
import {glb} from '../lib/glb.mjs'
const positions=[],colors=[]
function face(a,b,c,d,s){
 for(const pt of [a,b,c,a,c,d]){
  positions.push(...pt)
  colors.push((s>>16)/255,(s>>8&255)/255,(s&255)/255)
 }
}
for(let j=-2;j<=2;j++){
 const peak=14-1.55*Math.abs(j)
 function section(t){
  const a=Math.PI*t
  const point=(r,s)=>[r*Math.cos(a)+2*Math.sin(a)*(j/3),Math.sin(a)*(peak+r-8)-.42,j*1.46+s+Math.sin(a)*.9]
  return [point(8,.52),point(7,.52),point(7,-.52),point(8,-.52)]
 }
 for(let i=0;i<32;i++){
  const a=section(i/32),b=section((i+1)/32)
  for(let k=0;k<4;k++)face(a[k],a[(k+1)%4],b[(k+1)%4],b[k],k===3?0xff6841:k===1?0x912728:0xd93e27)
 }
 face(...section(0),0x6b2922);face(...section(1),0x6b2922)
}
writeFileSync(new URL('../examples/arch.glb',import.meta.url),glb({title:'Vermilion',meshes:{steel:{positions,colors}}}))
