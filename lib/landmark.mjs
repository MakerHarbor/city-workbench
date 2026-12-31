// Static, self-contained GLB 2 triangles. No loaders, file system, or network.
// Flatten transforms before fitting the whole default scene to a metric footprint.
const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]
const finite=Number.isFinite
const uint=n=>Number.isSafeInteger(n)&&n>=0
function requireGLB(ok,msg){if(!ok)throw Error('Landmark GLB: '+msg)}
function item(a,i){
  requireGLB(Array.isArray(a)&&uint(i)&&i<a.length&&a[i]&&typeof a[i]==='object','invalid reference')
  return a[i]
}
function vector(v,n){
  requireGLB(Array.isArray(v)&&v.length===n&&v.every(finite),'invalid numeric vector')
  return v
}
function matrix(n){
  if(n.matrix!==undefined){
    const m=vector(n.matrix,16)
    requireGLB(n.rotation===undefined&&n.translation===undefined&&n.scale===undefined&&
      m[3]===0&&m[7]===0&&m[11]===0&&m[15]===1,'expected an affine matrix or TRS')
    return m
  }
  const [x,y,z,w]=vector(n.rotation??[0,0,0,1],4)
  requireGLB(Math.abs(Math.hypot(x,y,z,w)-1)<.001,'rotation must be a unit quaternion')
  const [a,b,c]=vector(n.scale??[1,1,1],3)
  const t=vector(n.translation??[0,0,0],3)
  return [
    a*(1-2*(y*y+z*z)),a*2*(x*y+w*z),a*2*(x*z-w*y),0,
    b*2*(x*y-w*z),b*(1-2*(x*x+z*z)),b*2*(y*z+w*x),0,
    c*2*(x*z+w*y),c*2*(y*z-w*x),c*(1-2*(x*x+y*y)),0,
    ...t,1
  ]
}
function compose(a,b){
  const m=Array(16).fill(0)
  for(let j=0;j<16;j+=4)for(let i=0;i<4;i++)for(let k=0;k<4;k++)m[i+j]+=a[4*k+i]*b[j+k]
  requireGLB(m.every(finite),'invalid world transform')
  return m
}
function unpack(input){
  requireGLB(input instanceof Uint8Array||input instanceof ArrayBuffer,'expected binary input')
  const b=input instanceof ArrayBuffer?Buffer.from(input):Buffer.from(input.buffer,input.byteOffset,input.byteLength)
  const u=i=>b.readUInt32LE(i)
  requireGLB(b.length>=32&&b.length<=64*1024**2&&u(0)===0x46546c67&&u(4)===2&&u(8)===b.length,'invalid header or size')
  const end=20+u(12)
  requireGLB(end%4===0&&u(12)<=4*1024**2&&end+8<=b.length&&u(16)===0x4e4f534a,'bad JSON chunk')
  const bin=b.subarray(end+8)
  requireGLB(bin.length%4===0&&u(end)===bin.length&&u(end+4)===0x004e4942,'bad BIN chunk')
  let d
  try {d=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(20,end)))}
  catch {throw Error('Landmark GLB: invalid JSON')}
  requireGLB(d?.asset?.version==='2.0'&&d.buffers?.length===1,'expected glTF 2.0 with one buffer')
  const file=item(d.buffers,0)
  requireGLB(file.uri===undefined&&uint(file.byteLength)&&file.byteLength>0&&
    bin.length>=file.byteLength&&bin.length-file.byteLength<=3,'external buffer or invalid length')
  requireGLB(!d.animations?.length&&!d.skins?.length,'animations and skins are unsupported')
  const supported=s=>s==='KHR_materials_unlit'
  const required=d.extensionsRequired??[],used=d.extensionsUsed??[]
  requireGLB(Array.isArray(required)&&required.every(supported),'unsupported required extension')
  requireGLB(Array.isArray(used)&&used.every(s=>supported(s)||s==='KHR_materials_clearcoat'),
    'compression and other extensions are unsupported')
  // Only optional clearcoat can fall back to the underlying base material.
  for(const m of d.materials??[]){
    const ext=m?.extensions
    if(!ext)continue
    requireGLB(Object.keys(ext).every(s=>supported(s)||(s==='KHR_materials_clearcoat'&&used.includes(s))),
      'unsupported or undeclared material extension')
  }
  requireGLB(Array.isArray(d.bufferViews)&&Array.isArray(d.accessors),'missing views or accessors')
  for(const v of d.bufferViews){
    const start=v?.byteOffset??0
    requireGLB(v?.buffer===0&&!v.extensions&&uint(start)&&uint(v.byteLength)&&v.byteLength>0&&
      start+v.byteLength<=file.byteLength,'invalid or compressed buffer view')
    if(v.byteStride!==undefined)requireGLB(uint(v.byteStride)&&v.byteStride>=4&&v.byteStride%4===0&&v.byteStride<=252,'invalid stride')
  }
  for(const image of d.images??[]){
    requireGLB(image?.uri===undefined&&['image/png','image/jpeg'].includes(image?.mimeType),'external or unsupported image')
    item(d.bufferViews,image.bufferView)
  }
  return {d,bin}
}
const types=new Map([[5120,[1,'readInt8']],[5121,[1,'readUInt8']],[5122,[2,'readInt16LE']],
  [5123,[2,'readUInt16LE']],[5125,[4,'readUInt32LE']],[5126,[4,'readFloatLE']]])
function accessor(d,bin,a){
  const v=item(d.bufferViews,a.bufferView)
  const n=['','SCALAR','VEC2','VEC3','VEC4'].indexOf(a.type)
  requireGLB(n>=1&&types.has(a.componentType)&&!a.sparse&&!a.extensions&&
    uint(a.count)&&a.count>0,'unsupported accessor')
  const [bytes,read]=types.get(a.componentType)
  const offset=a.byteOffset??0, first=(v.byteOffset??0)+offset, stride=v.byteStride??n*bytes
  requireGLB(uint(offset)&&offset%bytes===0&&first%bytes===0&&stride>=n*bytes&&
    offset+(a.count-1)*stride+n*bytes<=v.byteLength,'accessor exceeds buffer view')
  return {...a,n,stride:v.byteStride,read:(i,k=0)=>bin[read](first+i*stride+k*bytes)}
}
function srgb(value){
  return Math.round(255*(value<=.0031308?12.92*value:1.055*value**(1/2.4)-.055))
}

export function importGlb(buffer,draw,{x,y,z,width,preserveOrigin=false}){
  requireGLB(typeof preserveOrigin==='boolean'&&[x,y,z].every(finite)&&
    (preserveOrigin&&width===undefined||finite(width)&&width>0&&width<=5000),'invalid placement or width')
  const {d,bin}=unpack(buffer)
  requireGLB(Array.isArray(d.nodes)&&d.nodes.length<=8192,'invalid node count')
  const accessors=d.accessors.map(a=>accessor(d,bin,a))
  const root=item(d.scenes,d.scene??0)
  requireGLB(Array.isArray(root.nodes)&&root.nodes.length<=d.nodes.length,'missing or repeated scene roots')
  const stack=root.nodes.map(i=>[i,identity,1]),seen=new Set(),warnings=new Set()
  const batches=[]
  let triangles=0,loX=Infinity,loY=Infinity,loZ=Infinity,hiX=-Infinity,hiY=-Infinity,hiZ=-Infinity
  // Stage every triangle before committing to draw, so malformed input leaves no fragments.
  function stage(p,m){
    requireGLB((p.mode??4)===4&&!p.targets&&!p.extensions&&p.attributes,'static uncompressed TRIANGLES only')
    const pos=item(accessors,p.attributes.POSITION)
    requireGLB(pos.type==='VEC3'&&pos.componentType===5126&&!pos.normalized,'expected float positions')
    const idx=p.indices===undefined?null:item(accessors,p.indices)
    if(idx)requireGLB(idx.type==='SCALAR'&&!idx.stride&&[5121,5123,5125].includes(idx.componentType)&&!idx.normalized,'invalid indices')
    const count=idx?idx.count:pos.count
    requireGLB(count%3===0&&triangles+count/3<=100000,'invalid triangle count or over 100000 triangles')
    const colors=p.attributes.COLOR_0===undefined?null:item(accessors,p.attributes.COLOR_0)
    if(colors)requireGLB(colors.count===pos.count&&[3,4].includes(colors.n)&&
      (colors.componentType===5126?!colors.normalized:[5121,5123].includes(colors.componentType)&&colors.normalized===true),'unsupported vertex colors')
    const divisor=colors?.componentType===5121?255:colors?.componentType===5123?65535:1
    const mat=p.material===undefined?{}:item(d.materials,p.material)
    const paint=mat.pbrMetallicRoughness??{}
    const factor=vector(paint.baseColorFactor??[1,1,1,1],4)
    requireGLB(factor.every(t=>t>=0&&t<=1),'base color out of range')
    const coat=mat.extensions?.KHR_materials_clearcoat
    if(coat!==undefined){
      requireGLB(coat&&typeof coat==='object'&&!Array.isArray(coat),'invalid optional clearcoat')
      warnings.add('Optional KHR_materials_clearcoat ignored. Only the base material is retained.')
    }
    for(const ref of [paint.baseColorTexture,paint.metallicRoughnessTexture,mat.normalTexture,mat.emissiveTexture,
      mat.occlusionTexture,coat?.clearcoatTexture,coat?.clearcoatRoughnessTexture,coat?.clearcoatNormalTexture]){
      if(ref===undefined)continue
      const texture=item(d.textures,ref?.index)
      item(d.images,texture.source)
      warnings.add('Embedded textures ignored. Only base color factors and vertex colors are used.')
    }
    if(mat.extensions?.KHR_materials_unlit)warnings.add('Unlit material converted to shaded vertex colors.')
    if(mat.alphaMode&&mat.alphaMode!=='OPAQUE')warnings.add('Alpha mask or transparency rendered opaque.')
    if(colors)warnings.add('Vertex colors averaged per triangle in linear space.')
    const out=new Float64Array(count/3*10)
    let k=0
    for(let i=0;i<count;i+=3){
      const rgb=[0,0,0]
      for(let j=0;j<3;j++){
        const v=idx?idx.read(i+j):i+j
        requireGLB(v<pos.count,'index outside POSITION')
        const a=pos.read(v),b=pos.read(v,1),c=pos.read(v,2)
        const X=m[0]*a+m[4]*b+m[8]*c+m[12]
        const Y=-(m[2]*a+m[6]*b+m[10]*c+m[14])
        const Z=m[1]*a+m[5]*b+m[9]*c+m[13]
        requireGLB([X,Y,Z].every(t=>finite(t)&&Math.abs(t)<1e15),'nonfinite or extreme coordinate')
        out[k++]=X;out[k++]=Y;out[k++]=Z
        loX=Math.min(loX,X);loY=Math.min(loY,Y);loZ=Math.min(loZ,Z)
        hiX=Math.max(hiX,X);hiY=Math.max(hiY,Y);hiZ=Math.max(hiZ,Z)
        for(let ch=0;ch<3;ch++){
          const value=colors?colors.read(v,ch)/divisor:1
          requireGLB(value>=0&&value<=1,'vertex color out of range')
          rgb[ch]+=value*factor[ch]/3
        }
      }
      out[k++]=(srgb(rgb[0])<<16)|(srgb(rgb[1])<<8)|srgb(rgb[2])
    }
    batches.push(out)
    triangles+=count/3
  }
  while(stack.length){
    const [i,parent,depth]=stack.pop()
    requireGLB(!seen.has(i)&&depth<=64,'repeated, cyclic or excessively deep node')
    const n=item(d.nodes,i)
    seen.add(i)
    requireGLB(n.skin===undefined&&!n.weights&&!n.extensions,'unsupported scene node')
    const m=compose(parent,matrix(n))
    const children=n.children??[]
    requireGLB(Array.isArray(children)&&seen.size+stack.length+children.length<=d.nodes.length,'invalid or repeated nodes')
    for(const child of children)stack.push([child,m,depth+1])
    if(n.mesh===undefined)continue
    const mesh=item(d.meshes,n.mesh)
    requireGLB(Array.isArray(mesh.primitives)&&!mesh.weights,'invalid or morphing mesh')
    for(const p of mesh.primitives)stage(p,m)
  }
  const span=Math.max(hiX-loX,hiY-loY),scale=preserveOrigin?1:width/span,height=scale*(hiZ-loZ)
  if(preserveOrigin){
    // Independent assemblies share one authored frame. Do not centre or ground individual pieces.
    requireGLB(span<=5000&&[loX+x,hiX+x,loY+y,hiY+y,loZ+z,hiZ+z].every(v=>Math.abs(v)<1e6),
      'invalid shared-coordinate bounds')
    width=span
  }
  requireGLB(span>0&&scale>0&&finite(scale)&&finite(height)&&height<1e5&&
    [x,y,z].every(t=>Math.abs(t)<1e6),'empty or invalid placement bounds')
  for(const out of batches){
    const point=k=>preserveOrigin?[x+out[k],y+out[k+1],z+out[k+2]]:
      [x+(out[k]-loX)*scale-(hiX-loX)*scale/2,
      y+(out[k+1]-loY)*scale-(hiY-loY)*scale/2,z+(out[k+2]-loZ)*scale]
    for(let i=0;i<out.length;i+=10)draw.tri('landmark',point(i),point(i+3),point(i+6),out[i+9])
  }
  return {triangles,width,height,scale,warnings:[...warnings]}
}
