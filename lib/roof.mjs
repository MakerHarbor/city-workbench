// Clip walls against a registered roof profile. Vertices contain X,Y,Z
// (east,elevation,-north), followed by any linearly interpolated attributes.
function clip(poly,signed){
 const out=[]
 let a=poly.at(-1)
 if(!a)return out
 let da=signed(a)
 for(const b of poly){
  const db=signed(b)
  if((da<0)!==(db<0)){
   const t=da/(da-db)
   out.push(a.map((x,i)=>x+t*(b[i]-x)))
  }
  if(db>=0)out.push(b)
  a=b;da=db
 }
 return out
}
export function roofCutter(fit){
 if(fit?.status!=='passed'||!(fit.span>0)||!(fit.top>0)||!Number.isFinite(fit.minProjection)||
    !Array.isArray(fit.axis)||fit.axis.length!==2||!fit.axis.every(Number.isFinite))throw Error('A checked roof profile is required')
 const points=fit.profile
 if(!Array.isArray(points)||points.length<2||points[0][0]!==0||points.at(-1)[0]!==1||
   !points.every(([q,h],i)=>Number.isFinite(h)&&h>0&&h<=fit.top&&(!i||q>points[i-1][0])))throw Error('Invalid roof profile')
 const project=v=>(v[0]*fit.axis[0]-v[2]*fit.axis[1]-fit.minProjection)/fit.span
 const minimum=Math.min(...points.map(v=>v[1]))
 const bands=[[-Infinity,0,points[0][1],0]]
 for(let j=1;j<points.length;j++){
  const [q,h]=points[j-1],[r,y]=points[j]
  bands.push([q,r,h,(y-h)/(r-q)])
 }
 bands.push([1,Infinity,points.at(-1)[1],0])
 return (tri,cap=false)=>{
  if(tri.every(v=>v[1]<minimum-1e-6))return [tri]
  const qs=tri.map(project),lo=Math.min(...qs),hi=Math.max(...qs)
  const result=[]
  for(const [l,r,b,s] of bands){
   if(lo>=r||hi<l)continue
   const roof=v=>b+(s?(project(v)-l)*s:0)
   let poly=clip(clip(tri,v=>project(v)-l),v=>r-project(v))
   if(cap)poly=poly.map(v=>[v[0],roof(v),...v.slice(2)])
   else poly=clip(poly,v=>roof(v)-v[1])
   for(let i=2;i<poly.length;i++){
    const a=poly[0],u=poly[i-1],v=poly[i]
    const x=u[0]-a[0],y=u[1]-a[1],z=u[2]-a[2]
    const p=v[0]-a[0],q=v[1]-a[1],w=v[2]-a[2]
    if(Math.hypot(y*w-z*q,z*p-x*w,x*q-y*p)>1e-8)result.push([a,u,v])
   }
  }
  return result
 }
}
