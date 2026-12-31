// Diagnostic draws reuse the landmark triangles. Keep the actual beauty pass
// intact, including its camera, lighting, reflections, time and draw counters.
export const layers=['wire','normals','slots','roughness','final']
const labels=['Topology','View normals','Material IDs','Base roughness','Final look']
export function checkLayer(mode,split){
 if(!layers.includes(mode)||!Number.isFinite(split)||split<0||split>1)throw Error('Invalid inspection mode or divider')
 return {mode,split}
}
export function slotColor(T,index){
 return new T.Color().setHSL((.54+index*.618033989)%1,.72,.32+index%3*.09)
}
export function diagnostic(T,group,meshes){
 const jobs=[]
 const wire=new T.MeshBasicMaterial({color:0x102022,wireframe:true,fog:false})
 const common={side:T.DoubleSide,fog:false}
 const normal=new T.MeshNormalMaterial({side:T.DoubleSide})
 const clay=new T.MeshBasicMaterial({...common,color:0xaeb9bf,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1})
 const slots=new Map()
 for(const [i,m] of meshes.entries()){
  if(!m.owner)continue
  const mesh=group.children[i]
  const key=String(m.name)
  if(!slots.has(key))slots.set(key,new T.MeshBasicMaterial({...common,color:slotColor(T,slots.size)}))
  const roughness=new T.MeshBasicMaterial({...common,color:new T.Color().setScalar(m.roughness)})
  jobs.push({mesh,original:mesh.material,slots:slots.get(key),roughness,wire:clay,normals:normal})
 }
 return (mode,render)=>{
  if(mode==='final')return
  try{
   for(const j of jobs){
    j.mesh.material=j[mode]
    if(mode==='wire'){
     j.lines??=new T.Mesh(j.mesh.geometry,wire)
     j.mesh.add(j.lines)
    }
   }
   render()
  }finally{
   for(const j of jobs){
    if(j.lines?.parent)j.mesh.remove(j.lines)
    j.mesh.material=j.original
   }
  }
 }
}
export function inspector({T,group,meshes,canvas,draw,finish,clean}){
 const apply=diagnostic(T,group,meshes)
 const section=document.createElement('section')
 section.id='analysis'
 section.innerHTML='<canvas aria-hidden="true"></canvas><div class="rule"></div><div class="compare"><div class="tabs"></div><input type="range" min="0" max="1000" step="1" aria-label="Diagnostic coverage"></div>'
 canvas.after(section)
 const overlay=section.querySelector('canvas'),rule=section.querySelector('.rule')
 const panel=section.querySelector('.compare'),slider=panel.querySelector('input')
 panel.hidden=clean
 const ctx=overlay.getContext('2d',{alpha:false})
 const button=document.createElement('button')
 button.textContent='Inspect landmark layers'
 button.onclick=()=>change('wire',.5)
 document.querySelector('#places').append(button)
 let state={mode:'final',split:0}
 const tabs=layers.map((name,i)=>{
  const b=document.createElement('button')
  b.textContent=labels[i]
  b.onclick=()=>change(name,state.split)
  section.querySelector('.tabs').append(b)
  return b
 })
 function slide(v){
  state.split=v;slider.value=Math.round(v*1000)
  overlay.style.clipPath='inset(0 '+100*(1-v)+'% 0 0)'
  rule.style.left=v*100+'%'
  rule.hidden=v===0||v===1
 }
 slider.oninput=()=>slide(+slider.value/1000)
 function reset(){
  section.hidden=true
  overlay.width=overlay.height=1
  state={mode:'final',split:0}
 }
 function change(mode,split=.5){
  checkLayer(mode,split)
  document.querySelector('details').open=false
  if(mode==='final'){reset();return}
  const refresh=state.mode!==mode
  state.mode=mode
  tabs.forEach((b,i)=>b.setAttribute('aria-pressed',String(layers[i]===mode)))
  section.hidden=false
  slide(split)
  if(refresh){finish();draw()}
 }
 reset()
 return {change,reset,state:()=>({...state}),capture(render){
  if(state.mode==='final')return
  if(overlay.width!==canvas.width||overlay.height!==canvas.height){
   overlay.width=canvas.width;overlay.height=canvas.height
  }
  apply(state.mode,()=>{
   render()
   ctx.drawImage(canvas,0,0)
  })
 }}
}
