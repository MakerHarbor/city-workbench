// The packed, world-space viewer meshes are the only source. Preserve indexed
// triangles, linear vertex colours and metallic/roughness values in binary glTF.
import * as T from '../vendor/dusk-three.mjs'
import {checkStatic} from './static-mesh.mjs'
const floats=s=>new Float32Array(Uint8Array.from(Buffer.from(s,'base64')).buffer)
const clamp=x=>Math.max(0,Math.min(1,x))
export function structureGlb(extras,credit=''){
 checkStatic(extras)
 const out={asset:{version:'2.0',generator:'City Workbench'},scene:0,scenes:[{nodes:[]}],nodes:[],meshes:[],materials:[],accessors:[],bufferViews:[],buffers:[]}
 if(credit)out.asset.copyright=credit
 let offset=0
 const chunks=[]
 function add(data,type,count,componentType,target=34962,misc={}){
  const b=Buffer.from(data.buffer,data.byteOffset,data.byteLength)
  const view=out.bufferViews.push({buffer:0,byteOffset:offset,byteLength:b.length,target})-1
  const pad=(-b.length)&3
  chunks.push(b,Buffer.alloc(pad));offset+=b.length+pad
  return out.accessors.push({bufferView:view,componentType,type,count,...misc})-1
 }
 const owners=new Map()
 for(const mesh of extras.meshes){
  const name=String(mesh.name??'Surface'),owner=mesh.owner??'Structures'
  if(!owners.has(owner)){
   const n=out.nodes.push({name:owner,children:[]})-1
   out.scenes[0].nodes.push(n);owners.set(owner,n)
  }
  const geometry=new T.BufferGeometry(),p=floats(mesh.positions)
  geometry.setAttribute('position',new T.BufferAttribute(p,3))
  const attrs={},prim={attributes:attrs,mode:4,material:out.materials.length}
  geometry.computeBoundingBox()
  attrs.POSITION=add(p,'VEC3',p.length/3,5126,34962,{min:geometry.boundingBox.min.toArray(),max:geometry.boundingBox.max.toArray()})
  if(mesh.index){
   const index=new Uint32Array(Uint8Array.from(Buffer.from(mesh.index,'base64')).buffer)
   geometry.setIndex(new T.BufferAttribute(index,1))
   prim.indices=add(index,'SCALAR',index.length,5125,34963)
  }
  geometry.computeVertexNormals()
  const normals=geometry.attributes.normal.array
  for(let i=0;i<normals.length;i+=3)if(!normals[i]&&!normals[i+1]&&!normals[i+2])normals[i+1]=1
  attrs.NORMAL=add(normals,'VEC3',p.length/3,5126)
  if(mesh.colours){
   const rgb=Buffer.from(mesh.colours,'base64'),rgba=Buffer.alloc(p.length/3*4,255)
   for(let i=0,j=0;i<rgb.length;i+=3,j+=4){rgba[j]=rgb[i];rgba[j+1]=rgb[i+1];rgba[j+2]=rgb[i+2]}
   attrs.COLOR_0=add(rgba,'VEC4',p.length/3,5121,34962,{normalized:true})
  }
  const light=mesh.light.map(x=>x*mesh.power),strength=Math.max(1,...light)
  const m={name,doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[...mesh.base.map(clamp),1],metallicFactor:clamp(mesh.metalness),roughnessFactor:clamp(mesh.roughness)},emissiveFactor:light.map(x=>clamp(x/strength))}
  if(mesh.opacity!=null){
   m.pbrMetallicRoughness.baseColorFactor[3]=mesh.opacity
   m.alphaMode='BLEND';m.doubleSided=!mesh.front
  }
  if(strength>1){
   out.extensionsUsed=['KHR_materials_emissive_strength']
   m.extensions={KHR_materials_emissive_strength:{emissiveStrength:strength}}
  }
  out.materials.push(m)
  const i=out.meshes.push({name,primitives:[prim]})-1
  out.nodes[owners.get(owner)].children.push(out.nodes.push({name,mesh:i})-1)
 }
 out.buffers.push({byteLength:offset})
 const json=Buffer.from(JSON.stringify(out)),pad=(-json.length)&3
 const head=Buffer.alloc(20),bin=Buffer.alloc(8)
 head.write('glTF');head.writeUInt32LE(2,4);head.writeUInt32LE(28+json.length+pad+offset,8)
 head.writeUInt32LE(json.length+pad,12);head.write('JSON',16)
 bin.writeUInt32LE(offset);bin.writeUInt32LE(0x004e4942,4)
 return Buffer.concat([head,json,Buffer.alloc(pad,32),bin,...chunks])
}
