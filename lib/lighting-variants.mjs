// Standalone, synchronous inspection-page function. Run inside an existing
// withRenderSlot / withReviewBudget job after warming the fixed view. No
// nested lock, browser request, disk cache, timers or exported pixel buffers.
//
// state() returns a plain JSON snapshot of the protected frame, excluding
// ONLY the scalar controls below. capture() draws and reads packed RGB(A).
// Each control has targets [[object, property], ...], an optional top-left
// [left,top,right,bottom) ROI and minFraction. Positive intensities mute to
// zero. Boolean adapters can use [object, property, false] for texture slots.
// restore(initial) may repair external state if the renderer moved the view.
export function lightingVariants({state,capture,controls,width,height,view,frame=0,
  threshold=3,bottomUp=true,restore}={}){
  const names=['sun','environment','interior','reflection']
  const validFrame=Number.isSafeInteger(frame)&&frame>=0
  const metrics={frames:0,samples:0,tests:[],viewRestored:false}
  const plan=[],bindings=[],uncovered=[]
  let object='lighting variants',phase='inspection plan',firstFailure=null
  let reference,initial,channels,dirty=false
  const fail=(rule,before,after)=>{
    const index=validFrame?frame:0
    firstFailure??={object,rule,frame:index,range:[index,index],
      before:{frame:index,...before},after:{frame:index,...after}}
  }
  const require=(ok,rule)=>{
    if(!ok)throw Error(rule)
  }
  const record=o=>o&&typeof o==='object'&&!Array.isArray(o)&&
    (Object.getPrototypeOf(o)===Object.prototype||Object.getPrototypeOf(o)===null)
  function snapshot(){
    const s=state()
    require(record(s)&&record(s.camera)&&Object.keys(s.camera).length&&
      Number.isFinite(s.exposure)&&s.exposure>0&&Number.isFinite(s.clock)&&
      Number.isFinite(s.trafficTime),'fixed camera, exposure and clocks')
    // Capture values now, even if the caller returns the same mutable
    // object after every draw. Never allow NaN to turn into null.
    return JSON.stringify(s,(_,x)=>{
      require(x===null||typeof x==='string'||typeof x==='boolean'||Number.isFinite(x)||
        Array.isArray(x)||record(x),'finite frame state')
      return x
    })
  }
  function check(active){
    require(snapshot()===initial,'fixed camera, exposure and clocks')
    for(const b of bindings)
      require(b.obj[b.key]===(b.name===active?b.off:b.on),'isolated lighting control')
  }
  function reset(){
    // A faulty adapter must not prevent restoration of any other light.
    let good=true
    for(let i=bindings.length-1;i>=0;i--){
      const {obj,key,on}=bindings[i]
      // A texture getter can fail on an unbound sampler. Its setter may
      // still be able to reattach the original texture.
      try{if(obj[key]===on)continue}catch{}
      try{obj[key]=on}catch{good=false}
    }
    require(good,'restore lighting controls')
  }
  function draw(active){
    check(active)
    const p=capture()
    require(p instanceof Uint8Array||p instanceof Uint8ClampedArray,'synchronous packed frame')
    channels??=p.length/(width*height)
    require((channels===3||channels===4)&&p.length===width*height*channels,'matching RGB or RGBA frames')
    check(active)
    metrics.frames++
    return p
  }
  function measure(p,[left,top,right,bottom]){
    let sum=0,maxAbs=0,different=0,changed=0
    for(let y=top;y<bottom;y++){
      let i=((bottomUp?height-y-1:y)*width+left)*channels
      for(let x=left;x<right;x++,i+=channels){
        const r=Math.abs(p[i]-reference[i]),g=Math.abs(p[i+1]-reference[i+1]),b=Math.abs(p[i+2]-reference[i+2])
        const d=Math.max(r,g,b)
        if(d>threshold)changed++
        if(d)different++
        maxAbs=Math.max(maxAbs,d)
        sum+=r+g+b
      }
    }
    const samples=(right-left)*(bottom-top)
    return {samples,changed,different,fraction:changed/samples,meanAbs:sum/(3*samples),maxAbs}
  }
  const full=[0,0,width,height]
  try{
    require(validFrame&&typeof view==='string'&&view.trim()&&
      typeof state==='function'&&typeof capture==='function'&&
      (restore===undefined||typeof restore==='function'),'fixed lighting view')
    require([width,height,width*height*names.length].every(n=>Number.isSafeInteger(n)&&n>0)&&
      typeof bottomUp==='boolean'&&Number.isInteger(threshold)&&threshold>=0&&threshold<255,
      'valid lighting readback')
    Object.assign(metrics,{frame,view,width,height,threshold,bottomUp})
    require(record(controls)&&Object.keys(controls).length===4,'four lighting controls')
    for(const name of names){
      object=name
      const {targets,roi=full,minFraction=.001}=controls[name]??{}
      require(Array.isArray(targets)&&targets.length>0,'nonempty control targets')
      require(Array.isArray(roi)&&roi.length===4&&[...roi].every(Number.isSafeInteger)&&
        roi[0]>=0&&roi[0]<roi[2]&&roi[2]<=width&&roi[1]>=0&&roi[1]<roi[3]&&roi[3]<=height,
        'nonempty lighting ROI')
      require(Number.isFinite(minFraction)&&minFraction>0&&minFraction<=1,'positive response threshold')
      const group=[]
      for(const target of targets){
        require(Array.isArray(target)&&[2,3].includes(target.length),'lighting target')
        const [obj,key,off=0]=target
        require(obj&&typeof obj==='object'&&typeof key==='string'&&key.trim()&&
          !bindings.some(b=>b.obj===obj&&b.key===key),'distinct lighting targets')
        const on=obj[key]
        require((on===true&&off===false)||(Number.isFinite(on)&&on>0&&off===0),'active lighting target')
        const binding={name,obj,key,on,off}
        group.push(binding)
        bindings.push(binding)
      }
      plan.push({name,group,roi:[...roi],minFraction})
    }
    object='lighting variants'
    phase='reference frame'
    initial=snapshot()
    // WebGL readback often reuses a scratch buffer. Preserve one copy.
    reference=new Uint8Array(draw())
    for(const {name,group,roi,minFraction} of plan){
      object=name
      phase='muted frame'
      let local
      dirty=true
      try{
        for(const {obj,key,off} of group)obj[key]=off
        local=measure(draw(name),roi)
      }finally{reset()}
      phase='restored frame'
      const restored=measure(draw(),full).different
      const row={frame,view,object,roi,minFraction,targets:group.length,...local,restored}
      metrics.tests.push(row)
      metrics.samples+=local.samples
      if(restored){
        fail('exact RGB restoration',{different:0},{different:restored})
        break
      }
      dirty=false
      if(!local.changed||local.fraction<minFraction)
        fail('visible lighting response',{minFraction,roi},{changed:local.changed,samples:local.samples})
    }
  }catch(error){
    fail(error?.message||'lighting inspection',{phase,complete:true},{phase,complete:false})
  }finally{
    if(initial!==undefined){
      let restored=true
      try{reset()}catch{restored=false}
      try{
        if(restore)require(!restore(JSON.parse(initial))?.then,'synchronous restoration')
      }catch{restored=false}
      try{
        reset()
        check()
        if(dirty&&reference&&measure(draw(),full).different)restored=false
      }catch{
        // Even a failed recovery readback may have touched a uniform.
        // Do not draw again or let a cleanup error hide the first fault.
        restored=false
        try{reset()}catch{}
      }
      metrics.viewRestored=restored
      if(!restored){
        fail('restore lighting and frame',{restored:true},{restored:false})
        uncovered.push('Frame recovery unverified.')
      }
    }
    for(const name of names){
      const row=metrics.tests.find(x=>x.object===name)
      if(!row||!row.samples||!row.changed||row.fraction<row.minFraction||row.restored)
        uncovered.push(name)
    }
  }
  if(uncovered.length&&!firstFailure)fail('complete lighting coverage',{controls:4},{missing:uncovered.length})
  return {ok:!firstFailure,metrics,firstFailure,uncovered}
}
