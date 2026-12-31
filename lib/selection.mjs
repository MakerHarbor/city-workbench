// Conditional adoption of a second fit. This is model selection, so the check
// cameras must be replaced for any later claim of independent accuracy.
export function selectProfile(control,candidate,tolerancePx=.1){
 if(!Number.isFinite(tolerancePx)||tolerancePx<0)throw Error('Invalid tolerance')
 const held=d=>d?.views?.filter(r=>r.role==='holdout')??[]
 const a=held(control),b=held(candidate)
 if(!a.length||a.length!==b.length||new Set(a.map(o=>o.id)).size!==a.length)throw Error('Expected matching independent views')
 const views=a.map(x=>{
  const y=b.find(v=>v.id===x.id)
  if(!y||x.owner!==y.owner||x.sourceSha256!==y.sourceSha256||!x.rows?.length||x.rows.length!==y.rows?.length||
     x.rows.some((r,i)=>r.y!==y.rows[i].y||r.measuredWidthPx!==y.rows[i].measuredWidthPx||r.beforePx!==y.rows[i].beforePx))
   throw Error('Different cameras, references or rows')
  const before=x.after.meanAbsolutePx,after=y.after.meanAbsolutePx
  if(![before,after].every(Number.isFinite))throw Error('Missing view errors')
  return {id:x.id,before,after,delta:after-before}
 })
 const regressions=views.filter(v=>v.delta>tolerancePx).map(v=>v.id)
 const meanChangePx=views.reduce((s,v)=>s+v.delta,0)/views.length
 return {choose:!regressions.length&&meanChangePx< -tolerancePx?'candidate':'control',tolerancePx,meanChangePx,regressions,views}
}
