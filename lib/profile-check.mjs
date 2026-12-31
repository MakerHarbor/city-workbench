// Compare two isolated, world-space models against the SAME measured photo
// rows. A change in horizontal position alone does not affect this metric.
import {meshSections} from './profile-photo.mjs'
const round=x=>Math.round(x*1e6)/1e6
const finite=Number.isFinite
const nat=x=>Number.isSafeInteger(x)&&x>=0
const vector=p=>Array.isArray(p)&&p.length===3&&p.every(finite)
function size(width,height){
 if(![width,height].every(n=>nat(n)&&n>0&&n<=1000000))throw Error('Invalid image dimensions')
}

// Y-up pinhole camera. Assume zero roll, principal point at image centre,
// and a known point on the vertical centreline at the specified image row.
export function profileCamera({width,height,eye,tip,tipRow,focalPx,near=.1,far=4000}={}){
 size(width,height)
 if(!vector(eye)||!vector(tip)||![tipRow,focalPx,near,far].every(finite)||tipRow<0||tipRow>=height||
    focalPx<=0||near<=0||far<=near)throw Error('Invalid profile camera')
 const dx=eye[0]-tip[0],dz=eye[2]-tip[2],distance=Math.hypot(dx,dz)
 if(!(distance>0)||!finite(distance))throw Error('Expected a side view')
 const tilt=Math.atan((tip[1]-eye[1])/distance)-Math.atan((height/2-tipRow)/focalPx)
 if(Math.abs(tilt)>=Math.PI/2)throw Error('Invalid profile camera pitch')
 const a=dx/distance,b=dz/distance,c=Math.cos(tilt),s=Math.sin(tilt)
 const right=[b,0,-a],up=[a*s,c,b*s],back=[a*c,-s,b*c]
 const dot=v=>v[0]*eye[0]+v[1]*eye[1]+v[2]*eye[2]
 const sx=2*focalPx/width,sy=2*focalPx/height,depth=-(far+near)/(far-near)
 const matrix=[]
 for(let i=0;i<3;i++)matrix.push(right[i]*sx,up[i]*sy,back[i]*depth,-back[i])
 matrix.push(-sx*dot(right),-sy*dot(up),-depth*dot(back)-2*far*near/(far-near),dot(back))
 if(!matrix.every(finite))throw Error('Invalid profile camera matrix')
 const row=y=>{
   if(!finite(y))throw Error('Invalid elevation')
   const z=distance*c+(y-eye[1])*s
   if(!(z>=near&&z<=far))throw Error('Point outside camera depth')
   return height/2-focalPx*((y-eye[1])*c-distance*s)/z
 }
 row(tip[1])
 return {matrix,tilt,distance,row}
}

// Narrow reader for the untransformed owner -> surface hierarchy emitted by
// structureGlb(). Fail closed on layouts requiring general glTF evaluation.
function fromGlb(input,owner){
 const b=input instanceof ArrayBuffer?Buffer.from(input):Buffer.from(input.buffer,input.byteOffset,input.byteLength)
 function valid(flag){if(!flag)throw Error('Expected an unmodified City Workbench structures GLB')}
 const u=i=>b.readUInt32LE(i)
 valid(b.length>=32&&b.length<=256*1024**2&&u(0)===0x46546c67&&u(4)===2&&u(8)===b.length&&u(16)===0x4e4f534a)
 const end=20+u(12)
 valid(end+8<=b.length&&end%4===0&&end<=8*1024**2&&u(end+4)===0x004e4942&&end+8+u(end)===b.length)
 const doc=JSON.parse(b.toString('utf8',20,end)),length=u(end)
 valid(doc.asset?.version==='2.0'&&doc.asset.generator==='City Workbench'&&doc.buffers?.length===1&&
   doc.buffers[0].byteLength===length&&!('uri' in doc.buffers[0])&&!doc.extensionsRequired?.length&&
   !doc.animations?.length&&!doc.skins?.length&&Array.isArray(doc.nodes)&&Array.isArray(doc.meshes))
 function node(i){
   const n=doc.nodes[i]
   valid(nat(i)&&n&&!['matrix','scale','translation','rotation','skin','extensions','weights'].some(k=>k in n))
   return n
 }
 const roots=doc.scenes?.[doc.scene??0]?.nodes
 valid(Array.isArray(roots)&&roots.length>0)
 const names=roots.map(i=>node(i).name)
 valid(names.every(n=>typeof n==='string'&&n.trim())&&new Set(names).size===names.length)
 if(!owner&&names.length!==1)throw Error('Choose an owner for a multi-structure GLB')
 const key=owner??names[0],i=names.indexOf(key)
 if(i<0)throw Error('Unknown structure owner '+key)
 const root=node(roots[i])
 valid(Array.isArray(root.children)&&root.children.length>0&&root.mesh===undefined&&
   new Set(root.children).size===root.children.length)
 let used=0
 function attribute(id,positions){
   const a=doc.accessors?.[id],v=doc.bufferViews?.[a?.bufferView],offset=v?.byteOffset??0
   valid(nat(id)&&a&&nat(a.bufferView)&&v&&v.buffer===0&&!v.byteStride&&!v.extensions&&
     !a.normalized&&!a.sparse&&!a.extensions&&!a.byteOffset&&nat(a.count)&&a.count>0&&
     a.type===(positions?'VEC3':'SCALAR')&&a.componentType===(positions?5126:5125))
   const bytes=a.count*(positions?12:4)
   used+=bytes
   valid(nat(offset)&&offset%4===0&&v.byteLength===bytes&&offset+bytes<=length&&used<=length)
   const start=end+8+offset
   const data=b.byteOffset%4===0?b.subarray(start,start+bytes):Uint8Array.from(b.subarray(start,start+bytes))
   return positions?new Float32Array(data.buffer,data.byteOffset,bytes/4):new Uint32Array(data.buffer,data.byteOffset,bytes/4)
 }
 const meshes=root.children.map(id=>{
   const n=node(id),mesh=doc.meshes[n.mesh],p=mesh?.primitives?.[0]
   valid(nat(n.mesh)&&!n.children?.length&&p&&mesh.primitives.length===1&&(p.mode??4)===4&&!p.targets&&!p.extensions)
   return {positions:attribute(p.attributes?.POSITION,true),indices:p.indices===undefined?undefined:attribute(p.indices,false)}
 })
 return {owner:key,meshes}
}

function model(input,owner){
 if(input instanceof Uint8Array||input instanceof ArrayBuffer)return fromGlb(input,owner)
 let meshes=Array.isArray(input)?input:input?.meshes
 if(!Array.isArray(meshes)||!meshes.length)throw Error('Supply model meshes or structures GLB bytes')
 const named=meshes.some(m=>m?.owner!==undefined)
 if(named){
   const names=new Set(meshes.map(m=>m?.owner))
   if(names.has(undefined)||!owner&&names.size>1)throw Error('Choose an owner for tagged meshes')
   owner??=meshes[0].owner
   meshes=meshes.filter(m=>m.owner===owner)
   if(!meshes.length)throw Error('Unknown structure owner '+owner)
 }
 return {meshes,owner}
}

export function checkProfile({width,height,matrix,observations,before,after,owner,tolerancePx=0}={}){
 size(width,height)
 if(owner!==undefined&&(typeof owner!=='string'||!owner.trim()))throw Error('Invalid owner')
 if(!finite(tolerancePx)||tolerancePx<0)throw Error('Invalid pixel tolerance')
 if(!Array.isArray(observations)||!observations.length||observations.length>1024||
    observations.some(r=>!r||!finite(r.y)||r.y<0||r.y>=height||!finite(r.widthPx)||r.widthPx<=0||r.widthPx>width||
    r.nominalHeightFraction!==undefined&&(!finite(r.nominalHeightFraction)||r.nominalHeightFraction<0||r.nominalHeightFraction>1)))
    throw Error('Supply visible observations with y and widthPx')
 const scanlines=observations.map(r=>r.y)
 if(new Set(scanlines).size!==scanlines.length)throw Error('Duplicate photo rows')
 const first=model(before,owner),second=model(after,owner)
 if(first.owner&&second.owner&&first.owner!==second.owner)throw Error('Mismatched structure owners')
 function score({meshes},label){
   const sections=meshSections({width,height,matrix,rows:scanlines,meshes})
   const values=sections.map(({y,widthPx,clipped},i)=>{
     if(clipped||widthPx==null)throw Error('Unobservable '+label+' mesh section at y='+y)
     const {widthPx:measuredWidthPx,nominalHeightFraction}=observations[i]
     return {y,...(nominalHeightFraction==null?{}:{nominalHeightFraction}),measuredWidthPx,
       modelWidthPx:widthPx,residualPx:round(widthPx-measuredWidthPx)}
   })
   const abs=values.map(v=>Math.abs(v.residualPx))
   return {meanAbsolutePx:round(abs.reduce((a,b)=>a+b,0)/abs.length),maxAbsolutePx:round(Math.max(...abs)),values}
 }
 const a=score(first,'before'),b=score(second,'after')
 const counts={improved:0,regressed:0,unchanged:0}
 const rows=a.values.map((v,i)=>{
   const next=b.values[i],changeAbsolutePx=round(Math.abs(next.residualPx)-Math.abs(v.residualPx))
   const status=changeAbsolutePx>tolerancePx?'regressed':changeAbsolutePx< -tolerancePx?'improved':'unchanged'
   counts[status]++
   return {y:v.y,measuredWidthPx:v.measuredWidthPx,beforePx:v.modelWidthPx,afterPx:next.modelWidthPx,
     beforeResidualPx:v.residualPx,afterResidualPx:next.residualPx,changeAbsolutePx,status}
 })
 return {owner:first.owner??second.owner??null,observed:rows.length,...counts,tolerancePx,
   changeMeanAbsolutePx:round(b.meanAbsolutePx-a.meanAbsolutePx),
   improvementFraction:a.meanAbsolutePx?round((a.meanAbsolutePx-b.meanAbsolutePx)/a.meanAbsolutePx):null,
   before:a,after:b,rows}
}
