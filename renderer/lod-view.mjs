// Decoder only for the world-space GLBs written by structure-glb.mjs.
// There are no external resources, node transforms, textures or interleaving.
export function readLevel(T,bin){
 const v=new DataView(bin),jsonBytes=v.getUint32(12,true),start=28+jsonBytes
 if(v.getUint32(0,true)!==0x46546c67||v.getUint32(4,true)!==2||v.getUint32(8,true)!==bin.byteLength||
    v.getUint32(16,true)!==0x4e4f534a||v.getUint32(start-4,true)!==0x004e4942||
    v.getUint32(start-8,true)+start!==bin.byteLength)throw Error('Invalid GLB layout')
 const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(bin,20,jsonBytes)))
 if(doc.asset?.generator!=='City Workbench'||doc.nodes.some(n=>n.matrix||n.translation||n.rotation||n.scale))throw Error('Expected City Workbench world coordinates')
 function attr(id,size,component,ArrayType){
  const a=doc.accessors[id],b=doc.bufferViews[a.bufferView]
  if(!b||b.buffer!==0||b.byteStride||a.sparse||a.componentType!==component||a.type!==(size===1?'SCALAR':'VEC'+size)||
     a.count*size*ArrayType.BYTES_PER_ELEMENT!==b.byteLength)throw Error('Unexpected landmark attribute')
  const data=new ArrayType(bin,start+(b.byteOffset||0)+(a.byteOffset||0),size*a.count)
  return new T.BufferAttribute(data,size,!!a.normalized)
 }
 const group=new T.Group()
 let triangles=0
 for(const m of doc.meshes)for(const p of m.primitives){
  if(p.mode!==4)throw Error('Expected triangles')
  const g=new T.BufferGeometry()
  g.setAttribute('position',attr(p.attributes.POSITION,3,5126,Float32Array))
  g.setAttribute('normal',attr(p.attributes.NORMAL,3,5126,Float32Array))
  if(p.attributes.COLOR_0!=null)g.setAttribute('color',attr(p.attributes.COLOR_0,4,5121,Uint8Array))
  if(p.indices!=null)g.setIndex(attr(p.indices,1,5125,Uint32Array))
  const n=g.index?.count??g.attributes.position.count
  if(!n||n%3!==0)throw Error('Invalid triangle count')
  triangles+=n/3
  const mat=doc.materials[p.material],params=mat.pbrMetallicRoughness
  const basic=new T.MeshStandardMaterial({
   color:new T.Color(...params.baseColorFactor.slice(0,3)),roughness:params.roughnessFactor,
   metalness:params.metallicFactor,emissive:new T.Color(...mat.emissiveFactor),
   emissiveIntensity:mat.extensions?.KHR_materials_emissive_strength?.emissiveStrength??1,
   opacity:params.baseColorFactor[3],transparent:mat.alphaMode==='BLEND',depthWrite:mat.alphaMode!=='BLEND',
   side:mat.doubleSided?T.DoubleSide:T.FrontSide,vertexColors:!!g.attributes.color
  })
  const mesh=new T.Mesh(g,basic)
  mesh.name=m.name
  group.add(mesh)
 }
 if(!triangles)throw Error('Empty landmark')
 return {group,triangles}
}
export function distanceLevel(ratio){
 if(!(ratio>0&&Number.isFinite(ratio)))throw Error('Expected a positive camera distance')
 return ratio<1.6?0:ratio<3.4?1:2
}
export function stats(series){
 if(!series.length||series.some(n=>n<0||!Number.isFinite(n)))throw Error('Invalid samples')
 const s=[...series].sort((a,b)=>a-b)
 const half=Math.floor(s.length/2)
 return {median:(s[half]+s[s.length-1-half])/2,p95:s[Math.ceil(.95*s.length)-1],samples:series}
}
function lighting(T,scene){
 // Procedural light cards. Only their filtered reflections enter the frame.
 const w=512,h=256,pixels=new Float32Array(w*h*4)
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const u=x/w,v=y/h
  const soft=v<.49?.04:.26+v*.46
  const warm=(u>.17&&u<.25&&v>.43&&v<.76?2.3:0)+3.2*Math.exp(-((u-.55)**2*2100+(v-.62)**2*210))
  const cool=(u>.74&&u<.81&&v>.42&&v<.83?2:0)+(u>.88&&u<.89&&v>.46&&v<.78?4:0)
  pixels.set([.55*soft+warm+.44*cool,.84*soft+.85*warm+.75*cool,soft+.68*warm+cool,1],(y*w+x)*4)
 }
 const tex=new T.DataTexture(pixels,w,h,T.RGBAFormat,T.FloatType)
 tex.mapping=T.EquirectangularReflectionMapping
 tex.needsUpdate=true
 scene.environment=tex
 scene.environmentIntensity=1.1
 scene.add(new T.HemisphereLight(0xcee8ff,0x715744,.76))
 for(const [color,strength,x,y,z] of [[0xffedc9,2.25,1,2,1],[0x9bcaff,2.6,-1,.8,-1],[0x9bcaff,.62,-1,.1,1]]){
  const lamp=new T.DirectionalLight(color,strength)
  lamp.position.set(x,y,z);scene.add(lamp)
 }
}
async function unpack(T,file){
 const src=Uint8Array.from(atob(file.data),c=>c.charCodeAt(0))
 const bin=await new Response(new Blob([src]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
 const digest=await crypto.subtle.digest('SHA-256',bin)
 const sha256=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
 if(file.sha256!==sha256||file.bytes!==bin.byteLength)throw Error('LOD '+file.level+' digest mismatch')
 return {level:file.level,bytes:file.bytes,sha256,...readLevel(T,bin)}
}
export async function startLod(T){
 const sel=s=>document.querySelector(s),params=new URLSearchParams(location.search)
 const canvas=sel('#stage'),panels=sel('#panels'),status=sel('#status'),wire=sel('#wire')
 const modeButtons=[...document.querySelectorAll('[data-mode]')]
 if(params.has('clean'))document.body.classList.add('clean')
 const models=[]
 for(const file of JSON.parse(sel('#files').textContent))models.push(await unpack(T,file))
 sel('#files').remove()
 const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true,preserveDrawingBuffer:true})
 renderer.setPixelRatio(params.has('print')?1:Math.min(1.5,devicePixelRatio))
 renderer.toneMapping=T.ACESFilmicToneMapping
 renderer.toneMappingExposure=1.14
 const scene=new T.Scene(),box=new T.Box3()
 for(const {group} of models){box.expandByObject(group);scene.add(group)}
 lighting(T,scene)
 const center=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3()),span=size.length()
 if(!Number.isFinite(span)||span<=0)throw Error('Invalid bounds')
 const lowProfile=size.y<Math.max(size.x,size.z)*.7
 let radius=Math.hypot(size.x,size.z)*.5
 if(lowProfile){
  // A roof can fill much less than the corners of its bounding rectangle.
  let r2=0
  for(const m of models)for(const item of m.group.children){
   const p=item.geometry.attributes.position.array
   for(let i=0;i<p.length;i+=3)r2=Math.max(r2,(p[i]-center.x)**2+(p[i+2]-center.z)**2)
  }
  radius=Math.sqrt(r2)
 }
 const defaultElevation=lowProfile?31:12
 const camera=new T.PerspectiveCamera(31,1,.002*span,120*span)
 const orbit=new T.OrbitControls(camera,canvas)
 orbit.target.copy(center)
 orbit.minDistance=span*.045;orbit.maxDistance=span*24
 orbit.minPolarAngle=.18;orbit.maxPolarAngle=Math.PI*.94
 orbit.enablePan=false
 const toRad=Math.PI/180,gl=renderer.getContext()
 const state={mode:'compare',levels:[]}
 let mode='compare',base=1,busy=false,changing=false,outlined=false,oldLabels=''
 const metrics=[]
 function frameDistance(aspect){
  const elev=size.y*.5+radius*(lowProfile?.65:.41)
  const r=Math.max(elev,radius/aspect)
  return r/Math.tan(camera.fov*toRad/2)*(lowProfile?1.19:1.31)+radius*.32
 }
 function panelCount(){return mode==='compare'?3:1}
 function adjust(){
  renderer.setSize(innerWidth,innerHeight,false)
  camera.aspect=innerWidth/(innerHeight*panelCount());camera.updateProjectionMatrix()
  base=frameDistance(camera.aspect)
 }
 const number=n=>n.toLocaleString('en-US')
 function labels(){
  const key=mode+':'+state.levels.map(o=>o.level).join(',')+':'+metrics.length
  if(key===oldLabels)return
  oldLabels=key
  panels.replaceChildren()
  for(const {level:i,triangles,bytes} of state.levels){
   const item=document.createElement('article')
   const line=(text,tag='span')=>{const el=document.createElement(tag);el.textContent=text;item.append(el)}
   line((mode==='auto'?'Auto · ':'')+'LOD '+i,'strong')
   line(number(triangles)+' tris')
   line((bytes/1e6).toFixed(2)+' MB')
   if(metrics[i])line(metrics[i].frameMs.median.toFixed(1)+' ms / rAF')
   panels.append(item)
  }
  for(const b of modeButtons)b.setAttribute('aria-pressed',String(b.dataset.mode===String(mode)))
 }
 function draw(show=true){
  const distance=camera.position.distanceTo(center)
  const ids=mode==='compare'?[0,1,2]:[mode==='auto'?distanceLevel(distance/base):mode]
  const rows=[]
  renderer.setScissorTest(true)
  for(const [i,id] of ids.entries()){
   for(const m of models)m.group.visible=m.level===id
   const x=Math.floor(innerWidth*i/ids.length),end=Math.floor(innerWidth*(i+1)/ids.length)
   renderer.setViewport(x,0,end-x,innerHeight);renderer.setScissor(x,0,end-x,innerHeight)
   renderer.render(scene,camera)
   const {level,bytes,sha256,triangles}=models[id]
   rows.push({level,bytes,sha256,triangles,calls:renderer.info.render.calls,drawnTriangles:renderer.info.render.triangles})
  }
  renderer.setScissorTest(false)
  Object.assign(state,{mode,levels:rows,distance,referenceDistance:base,zoom:base/distance,eye:camera.position.toArray(),
   target:center.toArray(),width:canvas.width,height:canvas.height,wire:outlined})
  if(show)labels()
  return {...state}
 }
 function pose(az,el,zoom){
  const a=az*toRad,e=el*toRad
  camera.position.set(Math.sin(a)*Math.cos(e),Math.sin(e),Math.cos(a)*Math.cos(e)).multiplyScalar(base/zoom).add(center)
  camera.lookAt(center)
 }
 function move(next,az,el,zoom){
  if(!['compare','auto',0,1,2].includes(next)||![az,el,zoom].every(Number.isFinite)||zoom<=0)throw Error('Invalid LOD camera')
  mode=next;adjust()
  changing=true
  pose(az,el,zoom);orbit.update();changing=false
  return draw()
 }
 function set(next='compare',az=28,el=defaultElevation,zoom=1){
  if(busy)throw Error('Measurement active')
  return move(next,az,el,zoom)
 }
 function reframe(next){
  if(!busy)move(next,orbit.getAzimuthalAngle()/toRad,90-orbit.getPolarAngle()/toRad,state.zoom)
 }
 function setWire(on){
  if(busy)return
  outlined=!!on
  for(const {group} of models)for(const m of group.children)m.material.wireframe=outlined
  wire.setAttribute('aria-pressed',String(outlined))
  return draw()
 }
 orbit.addEventListener('change',()=>{if(!changing&&!busy)draw()})
 addEventListener('resize',()=>reframe(mode))
 for(const b of modeButtons)b.onclick=()=>reframe(isNaN(+b.dataset.mode)?b.dataset.mode:+b.dataset.mode)
 sel('#home').onclick=()=>{if(!busy){setWire(false);set()}}
 wire.onclick=()=>setWire(!outlined)
 set()
 status.hidden=true
 async function measure(count=48){
  if(!Number.isInteger(count)||count<12||count>240||busy||document.hidden)throw Error('Use a visible idle tab and 12 to 240 samples per pass')
  const previous={mode,zoom:state.zoom,az:orbit.getAzimuthalAngle()/toRad,el:90-orbit.getPolarAngle()/toRad,wire:outlined}
  const width=innerWidth,height=innerHeight
  const points=models.map(()=>({frame:[],submit:[]}))
  let invalid=false
  const cancel=()=>{invalid=true}
  const order=[0,1,2,2,1,0],warmup=16
  const tick=()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(performance.now())))
  document.addEventListener('visibilitychange',cancel)
  addEventListener('resize',cancel)
  setWire(false)
  busy=true;orbit.enabled=false
  const buttons=[...document.querySelectorAll('button')]
  for(const b of buttons)b.disabled=true
  try{
   for(const [j,i] of order.entries()){
    status.textContent='Measuring LOD '+i+' · '+(j+1)+' / '+order.length
    status.hidden=document.body.classList.contains('clean')
    move(i,0,defaultElevation,1)
    let last
    for(let k=-warmup;k<=count;k++){
     const t=await tick()
     if(invalid||width!==innerWidth||height!==innerHeight||gl.isContextLost())throw Error('Interrupted measurement. Keep this tab visible at its original size.')
     pose(k*360/count,defaultElevation,1)
     const begin=performance.now()
     const snapshot=draw(false)
     const submission=performance.now()-begin
     if(k>0)points[i].frame.push(t-last)
     if(k>=0&&k<count)points[i].submit.push(submission)
     last=t
     if(k===0)points[i].base=snapshot.levels[0]
    }
    if(gl.getError()!==gl.NO_ERROR)throw Error('WebGL measurement failed')
   }
   metrics.length=0
   for(const {frame,submit,base:row} of points)metrics.push({...row,frameMs:stats(frame),submitMs:stats(submit)})
   return {width:canvas.width,height:canvas.height,elevation:defaultElevation,order,warmup,samplesPerPass:count,levels:metrics.slice(),
    definition:'Full viewport. Two isolated orbits per loaded level. frameMs measures rAF callback intervals. submitMs is main-thread draw submission, including driver stalls. Neither is GPU execution time.'}
  }finally{
   busy=false;orbit.enabled=true
   for(const b of buttons)b.disabled=false
   document.removeEventListener('visibilitychange',cancel);removeEventListener('resize',cancel)
   oldLabels='';status.hidden=true
   move(previous.mode,previous.az,previous.el,previous.zoom)
   setWire(previous.wire)
  }
 }
 sel('#measure').onclick=async()=>{try{await measure()}catch(e){status.textContent=e.message;status.hidden=false}}
 window.lodView={set,measure,setWire,inspect:()=>({...state,lost:gl.isContextLost(),webgl:gl.getError()})}
}
