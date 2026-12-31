// Keep each batch in one draw. A building's roof and shell are followed by
// coarse ledges/canopies and then fine vertical fins and floor bands.
export function streetDetail(T){
 const batches=[]
 let eligible=0
 function register(geometry,rows){
  if(!rows.length)return
  const p=geometry.getAttribute('position')
  for(const r of rows){
   // Exact world bounds include protruding fins and raised podiums.
   let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity
   for(let i=r.first;i<r.end;i++){
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i)
    x0=Math.min(x0,x);y0=Math.min(y0,y);z0=Math.min(z0,z)
    x1=Math.max(x1,x);y1=Math.max(y1,y);z1=Math.max(z1,z)
   }
   Object.assign(r,{x0,y0,z0,x1,y1,z1,tier:null,cut:r.end})
  }
  batches.push({geometry,rows,count:p.count})
  eligible+=rows.length
 }
 function compact(batch){
  const {geometry:g,rows,count}=batch
  if(!g.index){
   // WebGL reserves 65535 for mesh restart with 16-bit element indices.
   const data=count<=65535?new Uint16Array(count):new Uint32Array(count)
   g.setIndex(new T.BufferAttribute(data,1).setUsage(T.DynamicDrawUsage))
  }
  const dest=g.index.array
  let p=0,k=0
  for(const r of rows){
   if(r.cut===r.end)continue
   for(;p<r.cut;p++)dest[k++]=p
   p=r.end
  }
  for(;p<count;p++)dest[k++]=p
  g.setDrawRange(0,k)
  g.index.clearUpdateRanges()
  g.index.addUpdateRange(0,k)
  g.index.needsUpdate=true
 }
 function update(camera,height,mode='auto',reset=false){
  if(!['auto','full'].includes(mode))throw Error('Use auto or full street detail')
  if(!(height>0&&Number.isFinite(height)))throw Error('Expected physical canvas height')
  camera.updateMatrixWorld()
  const m=camera.matrixWorldInverse.elements
  const focal=.5*height*camera.projectionMatrix.elements[5]
  const tiers=[0,0,0]
  let omitted=0,updated=0
  for(const b of batches){
   let changed=false
   for(const r of b.rows){
    // Nearest depth of the whole building, not centre distance. Within the
    // near plane keep full detail. Use the same selection in reflections.
    const d=-m[14]-m[2]*(m[2]>0?r.x1:r.x0)-m[6]*(m[6]>0?r.y1:r.y0)-m[10]*(m[10]>0?r.z1:r.z0)
    const ppm=focal/Math.max(d,camera.near)
    const last=reset?null:r.tier
    // 0.2 m fins at ~0.4 px. 0.6 m parapets at ~0.4 px.
    const fine=last==null?2:last===0?1.8:2.2
    const coarse=last==null?.68:last===2?.75:.61
    const tier=mode==='full'||ppm>=fine?0:ppm>=coarse?1:2
    const next=tier===0?r.end:tier===1?r.medium:r.base
    tiers[tier]++
    if(r.cut!==next)changed=true
    r.cut=next;r.tier=mode==='full'?null:tier
    omitted+=(r.end-next)/3
   }
   if(changed){compact(b);updated++}
  }
  return {mode,eligible,tiers,omittedTriangles:omitted,updatedBatches:updated}
 }
 return {register,update,hasDetail:()=>eligible>0}
}
