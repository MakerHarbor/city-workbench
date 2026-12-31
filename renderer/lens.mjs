// One linear-light pass. Depth pairs approximate contact on both sides of a
// crease. Suppress pairs that straddle silhouettes or missing depth.
export function lensPass({T,renderer,scene,cam,stage,large}){
 const p=stage.optics,css=new T.Vector2()
 const target=new T.WebGLRenderTarget(2,2,{
  samples:Math.min(renderer.capabilities.maxSamples,large?4:2),
  type:T.HalfFloatType,depthBuffer:true,depthTexture:new T.DepthTexture(2,2,T.UnsignedIntType)
 })
 const quad=new T.Scene(),ortho=new T.OrthographicCamera(-1,1,1,-1,0,1)
 const mat=new T.ShaderMaterial({
  depthWrite:false,depthTest:false,
  uniforms:{plate:{value:target.texture},depthMap:{value:target.depthTexture},pixel:{value:new T.Vector2()},
   optic:{value:new T.Vector4(2**(p.exposure??0),p.contact??.6,p.bloom??.11,p.temperature??0)},
   lens:{value:new T.Vector3()}},
  vertexShader:`varying vec2 st;void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}`,
  fragmentShader:`
   varying vec2 st;uniform vec2 pixel;uniform vec4 optic;uniform vec3 lens;
   uniform sampler2D plate,depthMap;
   float metres(vec2 p){float d=texture2D(depthMap,p).r;return lens.x/(1.-d*(1.-lens.x/lens.y));}
   float lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
   void main(){
    vec3 c=texture2D(plate,st).rgb;
    float depth=metres(st);
    float radius=clamp(lens.z*1.9/depth,3.,32.);
    float occ=0.;vec3 scatter=vec3(0.);
    vec2 dir=vec2(.72,.694);
    for(int i=0;i<10;i++){
     float f=(float(i)+.55)/10.;
     dir=mat2(-.73737,-.67549,.67549,-.73737)*dir;
     vec2 d=dir*pixel*max(1.,radius*f);
     vec2 dz=depth-vec2(metres(st+d),metres(st-d));
     float scale=max(.08,depth/lens.z*radius*f);
     float slope=(dz.x+dz.y)/scale;
     occ+=smoothstep(.06,1.26,slope)*(1.-smoothstep(2.5,6.,max(abs(dz.x),abs(dz.y))/scale));
     vec2 halo=dir*pixel*max(1.,f*f*.008/pixel.y);
     vec3 a=texture2D(plate,st+halo).rgb,b=texture2D(plate,st-halo).rgb;
     scatter+=a*smoothstep(.25,1.2,lum(a))+b*smoothstep(.25,1.2,lum(b));
    }
    c*=1.-occ*.083*optic.y*(1.-smoothstep(850.,2100.,depth));
    c+=min(vec3(15.),scatter)*(.05*optic.z);
    vec2 v=st-.5;
    c*=optic.x*(1.-.36*dot(v,v))*vec3(1.+optic.w,1.,1.-optic.w);
    c=max(c,vec3(0.));
    // Gentle S-curve with a continuous shoulder. Keep colours in linear light.
    c=c*(1.31*c+.51)/(c*(1.3*c+.32)+.71);
    ${p.atmosphere===true?`
    // Keep neutral midtones. A slight split tone pushes the city into
    // cool shade while preserving the colour of reflected sunlight.
    float keyLevel=lum(c);
    float mids=smoothstep(.045,.45,keyLevel);
    vec3 tint=mix(vec3(.913,1.015,1.068),vec3(1.035,.996,.957),mids);
    c*=tint;
    c=mix(vec3(lum(c)),c,1.055);
    c*=1.+.05*(smoothstep(.08,.42,keyLevel)-.45);
    `:'c=mix(vec3(lum(c)),c,1.09);'}
    gl_FragColor=vec4(max(c,vec3(0.)),1.);
    #include <colorspace_fragment>
   }`
 })
 quad.add(new T.Mesh(new T.PlaneGeometry(2,2),mat))
 return ()=>{
  renderer.getDrawingBufferSize(css)
  target.setSize(css.x,css.y)
  mat.uniforms.pixel.value.set(1/css.x,1/css.y)
  mat.uniforms.lens.value.set(cam.near,cam.far,.5*css.y*cam.projectionMatrix.elements[5])
  renderer.setRenderTarget(target);renderer.render(scene,cam);renderer.setRenderTarget(null)
  const stats={...renderer.info.render}
  renderer.render(quad,ortho)
  // inspect() reports the content draw, plus the final colour pass.
  for(const k of ['triangles','calls'])renderer.info.render[k]+=stats[k]
 }
}
