// Serialise positions, vertex tints and scalar PBR settings only. No embedded scripts or network references.
const encode=a=>Buffer.from(a.buffer,a.byteOffset,a.byteLength).toString('base64')
export function packStatic(root){
 const meshes=[]
 root.updateMatrixWorld(true)
 root.traverseVisible(o=>{
  if(!o.isMesh)return
  if(o.isInstancedMesh||o.isSkinnedMesh||!o.material.isMeshStandardMaterial||o.material.map)throw Error('Use static standard materials without maps')
  const g=o.geometry.clone().applyMatrix4(o.matrixWorld),m=o.material
  const pos=g.getAttribute('position'),rgb=g.getAttribute('color')
  if(!pos||pos.itemSize!==3||!(pos.array instanceof Float32Array)||!pos.array.every(Number.isFinite))throw Error('Expected finite Float32 positions')
  const c=rgb&&m.vertexColors?Uint8Array.from({length:pos.count*3},(_,i)=>Math.max(0,Math.min(255,Math.round(255*rgb.getComponent(Math.floor(i/3),i%3))))):null
  meshes.push({name:o.name,...(o.userData.frame?{frame:true}:{}),...(m.transparent&&m.opacity<1?{opacity:m.opacity,front:m.side===0}:{}),positions:encode(pos.array),colours:c&&encode(c),index:g.index&&encode(Uint32Array.from(g.index.array)),
   base:m.color.toArray(),light:m.emissive.toArray(),power:m.emissiveIntensity,roughness:m.roughness,metalness:m.metalness})
  g.dispose()
 })
 if(!meshes.length)throw Error('No meshes')
 return {format:1,meshes}
}

export function checkStatic(data){
 if(data?.format!==1||!Array.isArray(data.meshes)||!data.meshes.length)throw Error('Expected packed static meshes')
 function binary(s,n){
  if(!s||typeof s!=='string'||s.length%4||/[^0-9a-zA-Z+/=]/.test(s))throw Error('Bad mesh attribute')
  const a=Uint8Array.from(Buffer.from(s,'base64'))
  if(!a.length||a.length%n||Buffer.from(a).toString('base64')!==s)throw Error('Bad mesh layout')
  return a
 }
 for(const m of data.meshes){
  if(!m||![m.base,m.light].every(c=>Array.isArray(c)&&c.length===3&&c.every(Number.isFinite))||
   ![m.power,m.roughness,m.metalness].every(Number.isFinite))throw Error('Missing material values')
  if(m.opacity!=null&&(!Number.isFinite(m.opacity)||m.opacity<=0||m.opacity>1||typeof m.front!=='boolean'))throw Error('Invalid optical material')
  const p=new Float32Array(binary(m.positions,12).buffer),n=p.length/3
  if(!p.every(Number.isFinite)||n<3||(!m.index&&n%3))throw Error('Invalid triangle positions')
  if(m.index&&new Uint32Array(binary(m.index,12).buffer).some(i=>i>=n))throw Error('Index outside mesh')
  if(m.colours&&binary(m.colours,3).length!==p.length)throw Error('Vertex colours do not match positions')
 }
}
