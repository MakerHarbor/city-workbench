// Bake an existing linear Three cube into Cycles' equirectangular world orientation.
// Radiance scanlines start at the zenith. The first readPixels row is the GL bottom.
export function environmentMap(T,renderer,texture){
 const w=2048,h=w/2
 const target=new T.WebGLRenderTarget(w,h,{depthBuffer:false})
 const canvas=new T.Scene(),cam=new T.OrthographicCamera(-1,1,1,-1,0,1)
 const m=new T.ShaderMaterial({
  uniforms:{cube:{value:texture}},depthTest:false,depthWrite:false,
  vertexShader:'varying vec2 st;void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader:`varying vec2 st;
   uniform samplerCube cube;
   void main(){
    float lat=(.5-st.y)*3.14159265,lon=(.5-st.x)*6.28318531;
    vec3 dir=vec3(cos(lon)*cos(lat),sin(lat),-sin(lon)*cos(lat));
    vec3 color=max(textureCube(cube,dir).rgb,vec3(0.));
    float major=max(color.r,max(color.g,color.b));
    float power=floor(log2(max(major,1e-20)))+1.;
    gl_FragColor=major<1e-15?vec4(0.):vec4(floor(color*exp2(8.-power)),128.+power)/255.;
   }`
 })
 const g=new T.PlaneGeometry(2,2),prev=renderer.getRenderTarget()
 try{
  canvas.add(new T.Mesh(g,m));renderer.setRenderTarget(target);renderer.render(canvas,cam)
  const bytes=new Uint8Array(w*h*4)
  renderer.readRenderTargetPixels(target,0,0,w,h,bytes)
  if(renderer.getContext().getError())throw Error('Probe readback failed')
  const chunks=[]
  for(let i=0;i<bytes.length;i+=32768)chunks.push(String.fromCharCode(...bytes.subarray(i,i+32768)))
  return {w,h,rgbe:btoa(chunks.join(''))}
 }finally{renderer.setRenderTarget(prev);target.dispose();g.dispose();m.dispose()}
}
