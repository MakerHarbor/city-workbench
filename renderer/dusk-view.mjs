import {environmentMap} from './probe-export.mjs'
import {lensPass} from './lens.mjs'
import {structureLight} from './structure-light.mjs'
import {buildDistrictBuildings} from './district-buildings.mjs'
import {dome} from './dusk-light.mjs'
import {surfaces} from './dusk-streets.mjs'
import {inspector} from './inspection.mjs'
const unpack=v=>Uint8Array.from(atob(v),c=>c.charCodeAt(0))
function addStatic(T,scene,data){
 const group=new T.Group()
 for(const m of data.meshes){
  const geometry=new T.BufferGeometry()
  const pos=new Float32Array(unpack(m.positions).buffer)
  geometry.setAttribute('position',new T.BufferAttribute(pos,3))
  if(m.colours)geometry.setAttribute('color',new T.BufferAttribute(unpack(m.colours),3,true))
  if(m.index)geometry.setIndex(new T.BufferAttribute(new Uint32Array(unpack(m.index).buffer),1))
  geometry.computeVertexNormals()
  const mat=new T.MeshStandardMaterial({color:new T.Color(...m.base),emissive:new T.Color(...m.light),
   emissiveIntensity:m.power,roughness:m.roughness,metalness:m.metalness,side:T.DoubleSide,vertexColors:!!m.colours})
  if(m.opacity!=null)Object.assign(mat,{transparent:true,opacity:m.opacity,depthWrite:false,side:m.front?T.FrontSide:T.DoubleSide})
  if(m.metalness>.58&&m.roughness<.17)mat.envMapIntensity=1.56
  const mesh=new T.Mesh(geometry,mat);mesh.name=m.name;group.add(mesh)
 }
 scene.add(group)
 return group
}
export async function startDusk(T,OrbitControls,HDRLoader){
 const source=unpack(document.getElementById('district-data').textContent.trim())
 const stage=await new Response(new Blob([source]).stream().pipeThrough(new DecompressionStream('gzip'))).json()
 const errors=[],scene=new T.Scene(),city=new T.Group(),sun=new T.Vector3(...stage.sun).normalize()
 const canvas=document.querySelector('#world'),renderer=new T.WebGLRenderer({canvas,antialias:true,powerPreference:'high-performance',preserveDrawingBuffer:true})
 renderer.debug.onShaderError=(gl,program,vs,fs)=>{errors.push(gl.getProgramInfoLog(program)+' '+gl.getShaderInfoLog(vs)+' '+gl.getShaderInfoLog(fs));console.error(errors.at(-1))}
 scene.add(city)
 const params=new URLSearchParams(location.search)
 const large=params.has('print')
 const cam=new T.PerspectiveCamera(40,innerWidth/innerHeight,.7,32000)
 const controls=new OrbitControls(cam,canvas)
 controls.minDistance=4;controls.maxDistance=11000;controls.maxPolarAngle=Math.PI*.9999
 const args={T,scene,city,sun,stage,renderer}
 dome(args,HDRLoader,unpack(stage.sky))
 const buildings=buildDistrictBuildings({...args,excludeIndices:stage.excludeIndices,sun:stage.sun})
 let detailMode=params.get('detail')??(large?'full':'auto'),detail,resetDetail=true
 const world=surfaces(args,buildings.heightMap)
 const air=stage.optics?.atmosphere===true
 scene.add(air?new T.HemisphereLight(0xc7dfff,0x736456,.54):new T.HemisphereLight(0xfff6f1,0x725878,.6))
 const key=new T.DirectionalLight(air?0xffdfc1:stage.optics?0xffdebd:0xffdbb3,air?2.42:stage.optics?2.55:2)
 key.position.copy(sun).multiplyScalar(500);scene.add(key)
 const [x,z,h]=stage.probe
 function probe(y){
  const box=new T.WebGLCubeRenderTarget(large?768:384,{type:T.HalfFloatType,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter})
  const eye=new T.CubeCamera(3,32000,box);eye.position.set(x,y,z);eye.update(renderer,scene)
  return box.texture
 }
 const low=probe(h*.17),high=probe(h*.84)
 buildings.setEnvironment(low,high)
 let construction=null,landmarks=null,layers=null,frameButton=null
 if(stage.extras){
  scene.environment=high;scene.environmentIntensity=1.42
  scene.fog=new T.FogExp2(air?0x939caa:0x878794,air?.00022:.000238)
  const group=addStatic(T,city,stage.extras)
  landmarks=group
  if(stage.extras.meshes.some(m=>m.owner))construction=structureLight({...args,group,key,low,high,large})
  if(params.has('plate'))group.visible=false
 }
 const stats={buildings:buildings.diagnostics,trees:world.trees,roads:stage.roads.length,water:stage.water.length,props:stage.extras?.meshes.length||0}
 const list=document.querySelector('#places'),label=document.querySelector('#label')
 const buttons=[]
 let chosen=0,busy=false,requested=0,nominal=40
 function adapt(f){return Math.min(112,360/Math.PI*Math.atan(Math.tan(f*Math.PI/360)*Math.max(1,1.06/cam.aspect)))}
 function inspect(){
  const gl=renderer.getContext()
  return {stats,index:chosen,detail,layer:layers?.state(),eye:cam.position.toArray(),target:controls.target.toArray(),fov:cam.fov,width:canvas.width,height:canvas.height,
   triangles:renderer.info.render.triangles,draws:renderer.info.render.calls,lost:gl.isContextLost(),webgl:gl.getError(),errors}
 }
 const lens=stage.optics&&!params.has('raw')&&renderer.extensions.has('EXT_color_buffer_float')?lensPass({T,renderer,scene,cam,stage,large}):null
 function render(){if(lens)lens();else renderer.render(scene,cam)}
 function draw(){
  // At an elevated eye the 9 cm between a bay and the flat base can round to
  // one depth code. Spend precision on the water instead of the first metre.
  if(air){
   const near=Math.max(.7,Math.min(12,cam.position.y*.032,cam.position.distanceTo(controls.target)*.046))
   if(near!==cam.near){cam.near=near;cam.updateProjectionMatrix()}
  }
  detail=buildings.detail.update(cam,canvas.height,detailMode,resetDetail)
  resetDetail=false
  requested=0;world.reflect(cam,large)
  layers?.capture(render)
  render()
 }
 function schedule(){if(!busy&&!requested){cam.position.y=Math.max(1.25,cam.position.y);requested=requestAnimationFrame(draw)}}
 function set(eye,target,fov,t=0,phase=1,owner=null){
  if(phase<1)layers?.reset()
  if(construction)construction.set(Math.min(1,Math.max(0,phase)),owner)
  busy=true
  world.clock.value=t;cam.position.fromArray(eye);controls.target.fromArray(target)
  nominal=fov;cam.fov=adapt(fov);cam.updateProjectionMatrix();controls.update()
  draw();busy=false
  return inspect()
 }
 function go(i){
  if(!Number.isInteger(i)||!stage.cameras[i])throw Error('Camera index')
  resetDetail=true
  const {eye,target,fov,name}=stage.cameras[i]
  chosen=i;label.textContent=name
  if(frameButton)frameButton.textContent='Show structural frame'
  buttons.forEach((button,k)=>button.setAttribute('aria-pressed',String(k===i)))
  document.querySelector('details').open=false
  return set(eye,target,fov)
 }
 for(const [i,shot]of stage.cameras.entries()){
  const b=document.createElement('button')
  b.textContent=String(i+1).padStart(2,'0')+'   '+shot.name;b.onclick=()=>go(i)
  list.appendChild(b);buttons.push(b)
 }
 if(params.has('clean'))document.querySelector('details').hidden=true
 document.querySelector('footer').textContent=stage.credit
 function size(){
  renderer.setPixelRatio(large?1:Math.min(devicePixelRatio,1.5))
  renderer.setSize(innerWidth,innerHeight,false);cam.aspect=innerWidth/innerHeight;cam.fov=adapt(nominal);cam.updateProjectionMatrix()
 }
 size()
 go(Math.max(0,Math.min(stage.cameras.length-1,Number(params.get('shot')||0)|0)))
 controls.addEventListener('change',schedule)
 addEventListener('resize',()=>{size();schedule()})
 addEventListener('keydown',e=>{
  if(e.key==='Escape'){document.querySelector('details').open=false;layers?.reset()}
  if(e.target?.type==='range')return
  if(e.key==='Home')go(0)
  if(e.key==='ArrowRight')go((chosen+1)%buttons.length)
  if(e.key==='ArrowLeft')go((chosen+buttons.length-1)%buttons.length)
 })
 document.querySelector('#loading').remove()
 function reveal(t,owner=null){
  if(!construction||!Number.isFinite(t))throw Error('Select generated landmarks and a numeric phase')
  layers?.reset()
  construction.set(Math.min(1,Math.max(0,t)),owner);draw()
  return inspect()
 }
 if(construction){
  const b=document.createElement('button')
  frameButton=b
  b.style.borderTop='1px solid #ffffff33'
  b.textContent='Show structural frame'
  b.onclick=()=>{
   reveal(construction.value<1?1:0)
   b.textContent=construction.value<1?'Show finished surfaces':'Show structural frame'
   document.querySelector('details').open=false
  }
  list.appendChild(b)
  if(!params.has('plate'))layers=inspector({T,group:landmarks,meshes:stage.extras.meshes,canvas,draw,
   clean:params.has('clean'),finish:()=>{construction.set(1);b.textContent='Show structural frame'}})
 }
 const detailButton=document.createElement('button')
 function detailLabel(){
  detailButton.textContent='Street detail  ·  '+(detailMode==='auto'?'Auto':'Full')
  detailButton.title=detailMode==='auto'?'Keep all facade details at every distance':'Adjust facade detail with zoom'
 }
 function setDetail(mode){
  if(!['auto','full'].includes(mode))throw Error('Use auto or full street detail')
  detailMode=mode;resetDetail=true;detailLabel();draw()
  return inspect()
 }
 if(buildings.detail.hasDetail()){
  detailLabel()
  detailButton.onclick=()=>setDetail(detailMode==='auto'?'full':'auto')
  list.appendChild(detailButton)
 }
 window.duskView={inspect,go,set,reveal,setDetail,cameras:stage.cameras}
 if(layers)window.duskView.inspectLayer=layers.change
 if(params.has('probes'))window.duskView.probe=which=>environmentMap(T,renderer,which==='high'?high:low)
}
