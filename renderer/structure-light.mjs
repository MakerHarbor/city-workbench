// Intersect the reflected ray with a local cylinder or the ground, then
// project the hit back into each of the pre-existing colour probes. Use
// infinite-distance directions for open sky and outside the probe volume.
// This is an approximation, not additional scene captures or ray tracing.
const localMirror=`
  uniform vec3 cwProbe;
  vec3 cwEnvironment(vec3 ray,float blur){
    float H=cwProbe.z;
    vec3 offset=cwAt-vec3(cwProbe.x,0.,cwProbe.y);
    float reach=clamp(H*1.23,160.,690.);
    float radius2=dot(offset.xz,offset.xz);
    float parallel=max(dot(ray.xz,ray.xz),.0001);
    float proj=dot(ray.xz,offset.xz);
    float exitM=(sqrt(max(0.,proj*proj+parallel*(reach*reach-radius2)))-proj)/parallel;
    float ground=max(.1,offset.y)/max(.0001,-ray.y);
    float travel=clamp(min(exitM,ground),.2,3.*reach);
    vec3 target=offset+ray*travel;
    float inside=1.-smoothstep(.42,.93,sqrt(radius2)/reach);
    float localWeight=inside*(1.-smoothstep(.015,.4,ray.y))*.86;
    vec3 shiftL=target-vec3(0.,.17*H,0.);
    vec3 shiftH=target-vec3(0.,.84*H,0.);
    vec3 dirL=ray+shiftL*inversesqrt(max(.01,dot(shiftL,shiftL)))*localWeight-ray*localWeight;
    vec3 dirH=ray+shiftH*inversesqrt(max(.01,dot(shiftH,shiftH)))*localWeight-ray*localWeight;
    vec3 a=textureCube(cwLow,dirL,blur+.16).rgb;
    vec3 b=textureCube(cwHigh,dirH,blur).rgb;
    return mix(a,b,smoothstep(.285,.674,offset.y/H));
  }
`
const coatedGlass=transparent=>`
  vec3 cwEye=normalize(cameraPosition-cwAt);
  vec3 cwN=inverseTransformDirection(normal,viewMatrix);
  float cwV=clamp(abs(dot(cwEye,cwN)),0.,1.);
  float cwEdge=1.-cwV;
  float cwGrazing=cwEdge*cwEdge*cwEdge*(.46+.54*cwEdge*cwEdge);
  // A subtle low-frequency bow in each pane, fixed in world space and
  // attenuated at distance. No frame-to-frame noise or screen-space lookup.
  vec3 cwAxis=vec3(cwN.z,0.,-cwN.x);
  float cwRipple=sin(dot(cwAt.xz,vec2(1.42,-.91))+.46*cwAt.y);
  vec3 cwWarp=cwAxis*(.0035*cwRipple)+vec3(0.,.0021*sin(1.7*cwAt.y),0.);
  vec3 cwRef=reflect(-cwEye,normalize(cwN+cwWarp*cwClose));
  float cwRough=clamp((roughnessFactor-.08)*5.,0.,1.);
  vec3 cwEnv=cwEnvironment(cwRef,.19+.74*cwRough);
  float cwGlow=pow(max(0.,dot(cwRef,cwSun)),24.);
  // The coated normal-incidence reflection is cool. Shallow views
  // approach a neutral mirror, retaining warm solar streaks.
  vec3 cwTint=mix(vec3(.305,.895,1.19),vec3(.84,.96,1.),max(cwGlow,cwGrazing));
  vec3 cwBounce=min(cwEnv,vec3(3.5))*cwTint;
  float cwUp=smoothstep(-.8,.32,cwRef.y);
  cwBounce+=vec3(.002,.017,.038)*(.52+.48*cwUp);
  float cwAmount=clamp(.56+.36*cwGrazing+.12*cwUp,.52,.94);
  outgoingLight=mix(outgoingLight*vec3(.45,.96,1.19),cwBounce,cwAmount);
  ${transparent?'diffuseColor.a=clamp(diffuseColor.a+.17+.32*cwGrazing+.09*cwGlow,.45,.985);':''}
`
const steelGlint=`
  vec3 cwView=normalize(cameraPosition-cwAt);
  vec3 cwPanelNormal=inverseTransformDirection(normal,viewMatrix);
  float cwFacing=smoothstep(-.16,.72,dot(cwPanelNormal,cwSun));
  vec3 cwHalf=cwView+cwSun;
  float cwSpec=max(0.,dot(cwPanelNormal,cwHalf*inversesqrt(max(.001,dot(cwHalf,cwHalf)))));
  float cwGlint=pow(cwSpec,78.)*cwFacing;
  outgoingLight*=mix(vec3(.60,.87,1.075),vec3(1.045,.98,.90),cwFacing);
  outgoingLight+=vec3(.45,.218,.078)*cwGlint;
`
// Use the floor coordinates of this loft, including its multi-level lobby.
// Each storey has a slow backing change and a shorter blind-scale variation.
// The functions are continuous around the wall and stable under camera moves.
const officeFinish=clear=>`
  float cwRow=(cwAt.y-cwOffice.x)/cwOffice.y;
  float cwLevel=floor(cwRow);
  float cwReadable=1.-smoothstep(.22,.95,fwidth(cwRow));
  float cwWide=1.-smoothstep(.41,.91,cwAt.y/cwOffice.z);
  float cwSeed=cwHash(vec3(cwLevel,8.7,3.4))*6.283185;
  float cwTenant=sin(dot(cwAt.xz,vec2(.094,.069))+cwSeed);
  float cwLocal=sin(dot(cwAt.xz,vec2(-.347,.291))+1.7*cwSeed);
  float cwCover=(.208*cwTenant+.062*cwLocal)*cwReadable;
  float cwDrift=sin(dot(cwAt,vec3(.203,.163,-.076)));
  roughnessFactor=clamp(.147+.124*cwWide+.023*cwDrift+${clear?'0.':'.045'},.09,.39);
  metalnessFactor=mix(.70,.29,cwWide);
  diffuseColor.rgb*=1.+.16*cwWide+cwCover*${clear?'1.':'.62'};
`
const officeReflection=`
  float cwBacking=1.+cwCover*(.76-.52*cwGrazing);
  outgoingLight*=cwBacking*vec3(.98,1.075,.94);
  outgoingLight+=vec3(.022,.039,.043)*cwWide*(1.-cwGrazing);
`
// A shell uses a satin, almost neutral finish. Preserve the warmer
// reflections near the sun and the blue tint on vertical glazing.
const satinShell=glazed=>`
  float cwLuma=dot(outgoingLight,vec3(.2126,.7152,.0722));
  float cwWarm=smoothstep(-.025,.12,outgoingLight.r-outgoingLight.b);
  float cwLift=1.+.48*(1.-smoothstep(.30,.86,cwLuma));
  vec3 cwSilver=mix(cwLuma*vec3(1.015,1.035,1.074),outgoingLight,.174+.53*cwWarm);
  ${glazed?`
    float cwRoof=smoothstep(.48,.89,abs(inverseTransformDirection(normal,viewMatrix).y));
    outgoingLight=mix(outgoingLight,cwSilver*cwLift,.90*cwRoof);
  `:`
    outgoingLight=cwSilver*cwLift;
  `}
`
// Use the same local reflection probes and camera as the rest of the district.
// A construction reveal only changes shading and visibility, never positions.
export function structureLight({T,city,renderer,group,stage,key,low,high,large}){
 const phase={value:1},channels=new Map(), owners=new Map(),blocks=[]
 const air=stage.optics?.atmosphere===true
 const box=new T.Box3()
 for(const [i,m] of stage.extras.meshes.entries()){
  if(!m.owner)continue
  const mesh=group.children[i],geo=mesh.geometry
  geo.computeBoundingBox()
  if(!owners.has(m.owner))owners.set(m.owner,{bounds:new T.Box3(),hasFrame:false})
  const item=owners.get(m.owner)
  item.bounds.union(geo.boundingBox);box.union(geo.boundingBox);item.hasFrame||=!!m.frame
  blocks.push({mesh,m,item})
 }
 if(!blocks.length)return phase
 const center=box.getCenter(new T.Vector3()),extent=box.getSize(new T.Vector3())
 const radius=Math.max(40,.57*extent.length())
 const probe=stage.probe??[center.x,center.z,Math.max(1,box.max.y)]
 const cwProbe=new T.Vector3(probe[0],probe[1],Math.max(1,probe[2]))
 const cwSun=air?new T.Vector3(...stage.sun).normalize():null
 // Bake a single light-space depth map for steel on glass and roof on seats.
 // The construction pass uses the final lighting rig.
 if(large){
  renderer.shadowMap.enabled=true
  renderer.shadowMap.type=T.PCFSoftShadowMap
  renderer.shadowMap.autoUpdate=false;renderer.shadowMap.needsUpdate=true
  key.target.position.copy(center);city.add(key.target)
  key.position.copy(center).addScaledVector(new T.Vector3(...stage.sun).normalize(),radius*4)
  key.castShadow=true;key.shadow.mapSize.setScalar(Math.min(renderer.capabilities.maxTextureSize,4096))
  Object.assign(key.shadow.camera,{left:-radius,right:radius,bottom:-radius,top:radius,near:.5,far:radius*8})
  key.shadow.camera.updateProjectionMatrix()
  key.shadow.normalBias=.09;key.shadow.bias=-.000025
  const shadow=new T.Mesh(new T.PlaneGeometry(radius*2.6,radius*2.6),new T.ShadowMaterial({color:0x081224,opacity:.32,depthWrite:false}))
  shadow.rotation.x=-Math.PI/2;shadow.position.set(center.x,.059,center.z)
  shadow.receiveShadow=true;city.add(shadow)
 }
 phase.set=(amount,owner)=>{
  if(owner!=null&&!channels.has(owner))throw Error('Unknown reveal owner')
  phase.value=amount
  for(const [id,u] of channels)u.value=owner==null||id===owner?amount:1
 }
 for(const {mesh,m,item} of blocks){
  if(!channels.has(m.owner))channels.set(m.owner,{value:1})
  const mat=mesh.material,axis=m.family==='loft'?'y':'x'
  const start=item.bounds.min[axis],end=item.bounds.max[axis],span=Math.max(1,end-start)
  const real=m.detail==='architectural'
  const tag=String(m.name).split('/').at(-1)
  const pane=real?/vision-glass|lantern-glass|lantern-highlights|atrium-(?:warm-)?glass|curtain wall/.test(tag):m.roughness<.235&&m.metalness>.27&&!m.frame
  const steel=real&&(m.frame||/brushed-steel|bevel|roof panels/.test(tag))
  const mullion=air&&real&&/spandrel|anodised-frames|gasket/.test(tag)
  const satin=air&&m.family==='shell'&&/roof panels|aluminium|curtain wall/.test(tag)
  const loft=air&&real&&m.family==='loft'
  const fin=loft&&['folded-column-face','column-return','brushed-steel','polished-bevel','recessed-led'].includes(tag)
  const grid=m.officeGrid
  const office=loft&&['vision-glass','spandrel'].includes(tag)&&Array.isArray(grid)&&
   grid.length===3&&grid.every(v=>Number.isFinite(v)&&v>=.001&&v<=1200)&&grid[0]<grid[2]
  mesh.castShadow=mesh.receiveShadow=large
  if(m.opacity)mesh.castShadow=false
  mat.customProgramCacheKey=()=>['structure',axis,pane,real,steel,!!m.opacity,air,mullion,satin,fin,office].join('-')
  mat.onBeforeCompile=s=>{
   Object.assign(s.uniforms,{
    ...(air?{cwSun:{value:cwSun},cwProbe:{value:cwProbe}}:{}),
    ...(office?{cwOffice:{value:new T.Vector3(...grid)}}:{}),
    cwLow:{value:low},cwHigh:{value:high},cwPhase:channels.get(m.owner),
    cwDomain:{value:new T.Vector3(start,span,Math.max(1,item.bounds.max.y))},
    cwFrame:{value:m.frame||!item.hasFrame?1:0}
   })
   s.vertexShader='varying vec3 cwAt;\n'+s.vertexShader.replace('#include <project_vertex>',`
    #include <project_vertex>
    cwAt=(modelMatrix*vec4(transformed,1.)).xyz;
   `)
   s.fragmentShader=`
    varying vec3 cwAt;
    uniform float cwPhase,cwFrame;
    uniform vec3 cwDomain;
    uniform samplerCube cwLow,cwHigh;
    ${air?'uniform vec3 cwSun;':''}
    ${office?'uniform vec3 cwOffice;':''}
    ${air&&pane?localMirror:''}
    float cwHash(vec3 p){p=fract(p*vec3(.108,.093,.097));p+=dot(p,p.yzx+31.54);return fract((p.x+p.z)*p.y);}
   `+s.fragmentShader
   s.fragmentShader=s.fragmentShader.replace('#include <normal_fragment_maps>',`
    #include <normal_fragment_maps>
    vec3 tile=floor(cwAt*vec3(.51,.26,.51));
    float cwNoise=cwHash(tile)-.5;
    float cwClose=1.-smoothstep(180.,870.,length(vViewPosition));
    roughnessFactor=clamp(roughnessFactor+cwNoise*.029*cwClose,.047,1.);
    ${office?officeFinish(pane):''}
    ${fin?`
     float cwRise=cwAt.y/cwDomain.z;
     float cwBelt=smoothstep(.09,.23,cwRise)*(1.-smoothstep(.48,.72,cwRise));
     // Fade subpixel polished bevels and recessed strip lights together.
     // Limit grazing stretch by using the smaller projected differential.
     float cwPixel=min(length(dFdx(cwAt)),length(dFdy(cwAt)));
     float cwSmall=smoothstep(.045,.50,cwPixel);
     roughnessFactor+=.08*cwBelt+.09*cwSmall;
    `:''}
    ${steel?`
     float cwMicro=length(fwidth(cwAt));
     float cwEdgePhase=dot(cwAt,vec3(9.7,2.3,11.84));
     float bru=sin(cwEdgePhase*4.+sin(cwAt.y*1.37))*(1.-smoothstep(.01,.19,cwMicro));
     vec3 grain=vec3(.022*bru,.014*sin(cwEdgePhase*.62),.019*bru);
     normal=normalize(normal+grain*(1.-smoothstep(.16,.89,cwMicro)));
     roughnessFactor=clamp(roughnessFactor+.032*bru+.055*smoothstep(.3,1.6,cwMicro),.1,.8);
    `:''}
   `)
   const reflectPane=air&&pane?coatedGlass(!!m.opacity):pane?`
    vec3 cwEye=normalize(cameraPosition-cwAt);
    vec3 cwN=inverseTransformDirection(normal,viewMatrix);
    vec3 cwR=normalize(reflect(-cwEye,cwN)+cwNoise*vec3(.012,.021,.009)*cwClose);
    vec3 cwMirror=mix(textureCube(cwLow,cwR,.78).rgb,textureCube(cwHigh,cwR,.48).rgb,
       smoothstep(.12,.74,cwAt.y/cwDomain.z));
    float cwEdge=clamp(1.-abs(dot(cwN,cwEye)),0.,1.);
    float cwAmount=${real?'.37+.56*pow(cwEdge,3.)':'.14+.44*pow(cwEdge,3.)'};
    ${m.opacity?'diffuseColor.a=min(.98,diffuseColor.a+.16+.38*pow(cwEdge,2.));':''}
    outgoingLight=mix(outgoingLight,min(vec3(2.),cwMirror)*vec3(.72,.91,1.03),cwAmount);
    ${m.opacity?'outgoingLight*=vec3(.80,1.02,1.05);':''}
   `:''
   // Keep landmark haze aligned with the sky. The default scene fog
   // remains in place for the other rendering paths.
   if(air)s.fragmentShader=s.fragmentShader.replace('#include <fog_fragment>','').replace('#include <colorspace_fragment>',`
    #ifdef USE_FOG
     vec3 cwLook=normalize(cwAt-cameraPosition);
     float cwFacingSun=pow(max(0.,dot(cwLook,cwSun)),13.);
     vec3 cwMist=mix(vec3(.056,.161,.264),vec3(.388,.211,.103),cwFacingSun);
     float cwAerial=1.-exp(-max(0.,length(cwAt-cameraPosition)-95.)*.000084);
     #if defined(FOG_EXP2)
      cwAerial=max(cwAerial,(1.-exp(-fogDensity*fogDensity*vFogDepth*vFogDepth))*.74);
     #endif
     gl_FragColor.rgb=mix(gl_FragColor.rgb,cwMist,min(.94,cwAerial));
    #endif
    #include <colorspace_fragment>
   `)
   s.fragmentShader=s.fragmentShader.replace('#include <opaque_fragment>',`
    ${reflectPane}
    ${office&&pane?officeReflection:''}
    ${air&&steel?steelGlint:''}
    ${fin?`
     outgoingLight*=1.-.29*cwBelt;
     float cwPeak=max(dot(outgoingLight,vec3(.2126,.7152,.0722)),0.);
     outgoingLight/=1.+cwPeak*cwSmall*(3.4+1.8*cwBelt);
    `:''}
    ${satin?satinShell(pane):''}
    ${mullion?'outgoingLight*=vec3(.39,.90,1.21);':''}
    ${office&&!pane?`
     outgoingLight+=vec3(.018,.051,.086)*(.85+.22*cwWide+.23*cwCover);
    `:''}
    float cwHeight=max(0.,cwAt.y);
    outgoingLight*=.78+.22*smoothstep(.2,7.,cwHeight);
    if(cwPhase<1.){
     float cwS=(cwAt.${axis}-cwDomain.x)/cwDomain.y;
     float cwGap=(cwPhase*1.16-.08)-cwS;
     if(cwGap<0. && cwFrame<.5) discard;
     vec3 cwSteel=vec3(.24,.88,.86)*(.29+.38*abs(normal.y)+.63*abs(normal.x));
     outgoingLight=mix(cwSteel,outgoingLight,smoothstep(-.01,.037,cwGap));
     outgoingLight+=vec3(.16,1.,.82)*1.24*exp(-abs(cwGap)*145.);
    }
    #include <opaque_fragment>
   `)
  }
 }
 return phase
}
