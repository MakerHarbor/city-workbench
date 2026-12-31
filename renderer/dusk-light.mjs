// The packaged HDR plate places its brightest sample at pixel
// (614,238) in 1024x512. Re-anchor that light to the selected elevation
// and azimuth. Clamp the baked hotspot and reconstruct an antialiased
// solar disk once so the probes, water and sky share the same key.
const atmosphereSky=`
  vec3 sunDir=normalize(light);
  float mu=clamp(dot(v,sunDir),0.,1.);
  float sunHeight=asin(clamp(sunDir.y,-1.,1.));
  vec2 st=vec2(.600098+(a-atan(sunDir.x,-sunDir.z))*.15915494,
               .5-max(.0004,h+.10738-sunHeight)*.31830989);
  vec3 plate=min(texture2D(lightDome,st).rgb,vec3(21.,11.,4.7));
  float west=pow(mu,8.);
  float forwardScatter=pow(mu,32.);
  float lowBand=exp(-max(.0,h)*5.8);
  vec3 air=mix(vec3(.056,.16,.31),vec3(.72,.31,.121),west);
  vec3 sky=plate*mix(vec3(.081,.158,.262),vec3(.176,.132,.096),west);
  sky/=1.+.63*sky;
  sky=mix(sky,vec3(.038,.135,.258),.42*smoothstep(.11,.85,h)*(1.-west));
  sky=mix(sky,air,(.58-.36*forwardScatter)*lowBand);
  // Thin, wind-sheared high cloud. Map a far layer into world space,
  // including a small camera-dependent shift during a travelling shot.
  vec2 field=v.xz/max(.105,v.y+.088)+cameraPosition.xz/7100.;
  vec2 cell=mat2(.94,.34,-.34,.94)*field;
  vec2 p=cell*vec2(1.06,3.84)+vec2(9.3,16.);
  float streak=fb(p);
  float detail=fb(p*4.87+vec2(streak*1.65,streak));
  float density=streak+.22*(detail-.5);
  float veil=smoothstep(.445,.76,density)*smoothstep(.026,.20,h);
  float rim=(1.-smoothstep(.54,.76,density))*smoothstep(.43,.55,density);
  vec3 vapour=mix(vec3(.202,.28,.365),vec3(.88,.468,.255),west);
  vapour*=.58+.5*detail+.27*rim;
  sky=mix(sky,vapour,.61*veil);
  sky+=vec3(.21,.077,.031)*rim*west*smoothstep(.07,.25,h);
  // Airlight remains directional just above the skyline, with no
  // abrupt transition between the horizon, dome, and distant relief.
  vec3 horizon=mix(vec3(.20,.303,.406),vec3(.87,.443,.189),west);
  sky=mix(horizon,sky,smoothstep(-.043,.161,h));
  float theta=length(v-sunDir);
  float aa=clamp(fwidth(theta)*.68,.00027,.0035);
  float disc=1.-smoothstep(.00465-aa,.00465+aa,theta);
  vec3 direct=vec3(1.,.635,.306);
  float halo=.34*exp(-theta*10.8)+.61*exp(-theta*53.);
  sky+=direct*(halo+disc*4.5)*(1.-.62*veil)*smoothstep(-.016,.024,h);
  gl_FragColor=vec4(max(sky,vec3(0.)),1.);
  #include <colorspace_fragment>
`
// Equirectangular light, separate plate for distant terrain and the flat city platform.
function relief({T,city,stage,sun}){
 if(!stage.relief)return
 const {cols,rows,ox,oy,scale,heights,inner=2400,blend=1500,offset=24}=stage.relief
 const pos=[],ind=[],col=[]
 for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
  const x=(i+.5-ox)*scale,z=(j+.5-oy)*scale,h=heights[i+j*cols],r=Math.hypot(x,z)
  const t=Math.max(0,Math.min(1,(r-inner)/blend))
  pos.push(x,Math.max(0,h-offset)*t*t*(3-2*t)-1.6,z)
  if(i&&j){const k=i+j*cols;ind.push(k-cols-1,k,k-1,k-cols-1,k-cols,k)}
 }
 const g=new T.BufferGeometry()
 g.setAttribute('position',new T.Float32BufferAttribute(pos,3));g.setIndex(ind);g.computeVertexNormals()
 const mat=new T.ShaderMaterial({uniforms:{light:{value:sun}},side:T.DoubleSide,vertexShader:`
  varying vec3 p,N;
  void main(){p=position;N=normal;gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}
 `,fragmentShader:`
  varying vec3 p,N; uniform vec3 light;
  float seed(vec2 st){vec3 p=fract(st.xyx*vec3(.0951,.0842,.0811));p+=dot(p,p.yzx+31.);return fract((p.x+p.y)*p.z);}
  void main(){
   if(cameraPosition.y<0.&&p.y<.17)discard;
   vec3 look=normalize(p-cameraPosition);
   float distanceM=length(p-cameraPosition);
   vec3 sun=light;
   float facing=pow(max(dot(look,sun),0.),8.);
   float ridge=smoothstep(20.,130.,p.y);
   vec3 haze=${stage.optics?.atmosphere===true
     ?'mix(vec3(.144,.249,.364),vec3(.72,.376,.16),facing)'
     :'mix(vec3(.136,.196,.29),vec3(.56,.305,.186),facing)'};
   float d=1.-exp(-max(0.,distanceM-1600.)*.000073);
   float slope=clamp(dot(normalize(N),sun),0.,1.);
   float v=seed(floor(p.xz*.191));
   vec3 canopy=vec3(.013,.027,.038)*(.77+.42*v)+vec3(.17,.103,.056)*slope;
   float glint=pow(seed(floor(p.xz/vec2(7.,8.))),16.)*(1.-ridge)*.29;
   vec3 c=mix(canopy+vec3(.58,.29,.133)*glint,haze,d);
   c=mix(c,haze,smoothstep(12000.,24000.,distanceM));
   gl_FragColor=vec4(c,1.);
   #include <colorspace_fragment>
  }`})
 const ridges=new T.Mesh(g,mat);ridges.name='Distant relief';city.add(ridges)
}
export function dome(args,HDRLoader,bytes){
 const {T,scene,sun}=args
 const sky=new T.Mesh(new T.SphereGeometry(17000,48,28),new T.ShaderMaterial({
 side:T.BackSide,depthWrite:false,vertexShader:`varying vec3 d;void main(){
   d=position;gl_Position=projectionMatrix*viewMatrix*vec4(position+cameraPosition,1.);
   gl_Position.z=gl_Position.w*.999999;
 }`}))
 sky.renderOrder=-500;sky.frustumCulled=false;scene.add(sky)
 relief(args)
 const texData=new HDRLoader().setDataType(T.HalfFloatType).parse(bytes.buffer)
 const hdr=new T.DataTexture(texData.data,texData.width,texData.height,T.RGBAFormat,T.HalfFloatType)
 hdr.colorSpace=T.LinearSRGBColorSpace;hdr.magFilter=hdr.minFilter=T.LinearFilter;hdr.wrapS=T.RepeatWrapping;hdr.needsUpdate=true
 const m=sky.material
 m.uniforms={lightDome:{value:hdr},light:{value:sun}}
 m.fragmentShader=`varying vec3 d;
 uniform sampler2D lightDome; uniform vec3 light;
 float noise2(vec2 p){
  vec3 v=fract(p.xyx*vec3(.1081,.1274,.1711));
  v+=dot(v.yxz,v+11.13);return fract((v.x+v.z)*v.y);
 }
 float fb(vec2 p){
  float result=.0,w=.51;
  for(int k=0;k<6;k++){
   vec2 q=floor(p),f=fract(p);f=f*f*(3.-2.*f);
   result+=w*mix(mix(noise2(q),noise2(q+vec2(1.,0)),f.x),mix(noise2(q+vec2(0,1)),noise2(q+1.),f.x),f.y);
   w*=.5;p=mat2(1.65,1.28,-1.28,1.65)*p+1.71;
  }
  return result;
 }
 void main(){
  vec3 v=normalize(d);
  float a=atan(v.x,-v.z);
  float h=asin(clamp(v.y,-1.,1.));
  ${args.stage.optics?.atmosphere===true?atmosphereSky:`
  // Rotate the photographed sun to the hero key. Roll off unclipped highlights.
  vec2 uv=vec2(.6000+(a-atan(light.x,-light.z))*.15915494,.50-max(.0004,h+.041)*.31830989);
  vec3 env=texture2D(lightDome,uv).rgb;
  float wedge=pow(max(0.,dot(v,light)),7.);
  float low=exp(-max(.0,h)*6.);
  vec3 sun=vec3(1.,.46,.209);
  vec3 c=env*mix(vec3(.166,.184,.24),vec3(.229,.141,.114),low);
  c=c/(.98+c);
  vec2 cloudCoord=v.xz/max(.075,v.y+.09)*vec2(1.75,5.);
  float mist=fb(cloudCoord+vec2(9.,18.));
  float fine=fb(cloudCoord*7.5+mist*2.);
  float wisps=smoothstep(.48,.82,mist+.16*(fine-.4))*smoothstep(.075,.31,h);
  c=mix(c,vec3(.196,.181,.237)+vec3(.18,.075,.04)*fine,wisps*.63);
  c*=mix(vec3(.94,.91,1.046),vec3(1.06,.91,.925),wedge);
  c+=vec3(.105,.04,.019)*smoothstep(.15,.72,h)*wisps;

  c+=sun*pow(wedge,18.)*.12;
  vec3 fog=mix(vec3(.136,.196,.29),vec3(.56,.305,.186),wedge);
  c=mix(fog,c,smoothstep(-.05,.049,h));
  ${args.stage.optics?`
  c=mix(mix(vec3(.33,.365,.482),vec3(.779,.445,.236),wedge),c,
    mix(smoothstep(-.015,.21,h),1.,smoothstep(.44,.89,wedge)));
  `:''}
  gl_FragColor=vec4(c,1.);
  #include <colorspace_fragment>
  `}
 }`
 m.needsUpdate=true
}
