// Optional offline smoke test. All geometry is fictional and in local metres.
import gameBrowser from '../lib/game-browser.cjs'
import {mkdirSync, writeFileSync} from 'node:fs'
import {resolve,dirname} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

const root=fileURLToPath(new URL('../',import.meta.url))
const [flag,dest,...extra]=process.argv.slice(2)
assert(flag==='--out' && dest && !extra.length,'Usage: node tools/street-example.mjs --out NEW_DIRECTORY')
const out=resolve(dest), deps=resolve(process.env.DEPS || resolve(root,'node_modules'))
const dependency=file=>import(pathToFileURL(resolve(deps,file)))
const {build}=await dependency('esbuild/lib/main.js')
const {chromium}=await dependency('playwright-core/index.mjs')

// This function is bundled with its imports below, then evaluated inside Chrome.
function promenade(){
  const city=new T.Scene(), web=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true})
  const width=1600,height=900
  web.setSize(width,height)
  const sun=new T.Vector3(.39,.15,-1).normalize()
  const sky=new T.Mesh(new T.SphereGeometry(1600,32,16),new T.ShaderMaterial({
    side:T.BackSide,depthWrite:false,uniforms:{sun:{value:sun}},
    vertexShader:`varying vec3 ray;void main(){
      ray=position-cameraPosition;
      gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);
    }`,
    fragmentShader:`varying vec3 ray;uniform vec3 sun;
    void main(){
      vec3 n=normalize(ray);
      float a=max(0.,dot(n,sun));
      vec3 c=mix(vec3(.95,.46,.327),vec3(.025,.07,.19),smoothstep(-.03,.43,n.y));
      c+=vec3(1.,.55,.25)*(.49*pow(a,22.)+.38*pow(a,280.));
      gl_FragColor=vec4(c,1.);
      #include <colorspace_fragment>
    }`
  }))
  city.add(sky)
  const boxes=new Map()
  function box(x,y,z,w,h,d,color){
    if(!boxes.has(color)) boxes.set(color,[])
    boxes.get(color).push(new T.Matrix4().makeScale(w,h,d).setPosition(x,y,z))
  }
  // Supply normals implicitly via face derivatives. "bay" stores metres along
  // each wall, its span and the horizontal tangent. Role 1 denotes a roof.
  const pos=[],bay=[],detail=[],facade=[], heights=new Uint8Array(1024*1024)
  let buildings=0
  function tower(x,z,w,d,h,style){
    const geometry=new T.BoxGeometry(w,h,d).translate(x,h*.5,z).toNonIndexed()
    const {position:p,normal:n}=geometry.attributes,seed=(++buildings*.618034)%1
    for(let i=0;i<p.count;i++){
      const u=n.getZ(i),v=-n.getX(i),span=Math.abs(u)*w+Math.abs(v)*d
      pos.push(p.getX(i),p.getY(i),p.getZ(i))
      bay.push((p.getX(i)-x)*u+(p.getZ(i)-z)*v+span*.5,span,u,v)
      detail.push(h,Math.round(h/3.65),seed,12)
      facade.push(Math.abs(n.getY(i)),style,0)
    }
    for(let j=Math.round(512+(z-d/2)/4);j<Math.round(512+(z+d/2)/4);j++)
      heights.fill(Math.round(255*h/640),1024*j+Math.round(512+(x-w/2)/4),1024*j+Math.round(512+(x+w/2)/4))
    box(x,h+.22,z,w+.2,.44,d+.2,0x39495a)
    box(x,h+1.7,z,w*.62,3,d*.55,0x263244)
  }
  const trees=[],shrubs=[],lamps=[],vehicles=[]
  for(const side of [-1,1]){
    for(let i=0;i<7;i++){
      const z=21-i*37
      tower(side*(29+2*(i%2)),z,24,30,[48,77,34,110,59,46,86][(i+side+1)%7],[6,4,8,6,7,10,4][i])
      tower(side*(63+3*(i%3)),z-5,26,33,78+(i*53%90),5+i%4)
      box(side*16.8,4.12,z,1.6,.20,28,0x36465c)
      box(side*16.01,4.03,z,.04,.055,28,0xffd799)
    }
    box(side*13,.04,-81,10,.16,258,0x3a414c)
    for(let i=0;i<86;i++)box(side*13,.121,46-3*i,9.7,.002,.026,0x242c38)
    box(side*8,.08,-81,.21,.18,258,0x959da3)
    box(side*7.72,.007,-81,.1,.01,258,0xbfc7cf)
    for(let j=0;j<32;j++){
      const z=34-j*7.6
      box(side*3.94,.006,z,.12,.01,3,0xbfc7cf)
      trees.push({x:side*10.9,z,r:2.7+.72*Math.sin(j*9+side),id:side+'-'+j})
      for(let k=-2;k<=2;k++)
        shrubs.push({x:side*9.92,z:z+k*.82,r:.51+.07*Math.cos(j+k),id:'shrub'+side+'-'+j+'-'+k,shrub:true})
      if(j%3===0){
        lamps.push({x:side*7.5,y:7.98,z:z-3.8})
        box(side*8.7,4,z-3.8,.097,8,.097,0x343f51)
        box(side*8.1,8.1,z-3.8,1.4,.13,.19,0x343f51)
        box(side*7.5,8,z-3.8,.78,.093,.25,0xffedca)
      }
    }
    for(let lane=0;lane<2;lane++)for(let j=0;j<10;j++) {
      const v=-side*(8.5+lane*2),index=2*j+lane+(side>0?0:1)
      const z=10-lane*9-j*20+Math.sin(j*5+side)*3
      vehicles.push({x:side*(1.96+lane*3.94),y:0,z:z-v,v,yaw:v>0?0:Math.PI,l:4.52,
        color:[0xb7c6d1,0x2c3743,0x6f291e,0xece7de,0x294c68][index%5],suv:index%4===1,taxi:index%8===2})
    }
  }
  for(let i=0;i<19;i++)tower(-242+26*i,-341-(i%3)*38,23,29,16+i*43%89,4+i%5)
  box(0,-.36,-364,570,.72,116,0x4b596c)
  box(0,-.13,-215,320,.24,12,0x4b596c)
  for(let j=0;j<12;j++)box(j*1.3-7.15,.01,-201,.55,.01,3.9,0xe1e2de)
  box(0,.36,-219,300,.72,.3,0x344459)
  box(0,.79,-219,300,.042,.38,0xfdd392)
  const harbor=new T.Mesh(new T.PlaneGeometry(880,140).rotateX(-Math.PI/2),new T.ShaderMaterial({
    vertexShader:`varying vec2 p;void main(){
      p=position.xz;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
    }`,
    fragmentShader:`varying vec2 p;void main(){
      float chop=sin(8.*p.y+sin(p.x*.43))*sin(p.x*.8-3.19*p.y);
      vec3 c=mix(vec3(.09,.15,.22),vec3(.71,.44,.29),.38+.15*chop+.1*sin(.18*p.x));
      gl_FragColor=vec4(c,1.);
      #include <colorspace_fragment>
    }`
  }))
  harbor.position.set(0,-.38,-264)
  city.add(harbor)
  const attrs=new T.BufferGeometry()
  for(const [key,data,count] of [['position',pos,3],['bay',bay,4],['detail',detail,4],['facade',facade,3]])
    attrs.setAttribute(key,new T.Float32BufferAttribute(data,count))
  const districtH=new T.DataTexture(heights,1024,1024,T.RedFormat)
  districtH.needsUpdate=true
  const uniforms={districtH,sunAxis:sun,skyMist:new T.Color(0x8d96ad),lightMist:new T.Color(0xe3a47d),
    haze:.00162,front:0,process:0,hasEnv:false,lowEnv:null,highEnv:null}
  for(const key in uniforms)uniforms[key]={value:uniforms[key]}
  city.add(new T.Mesh(attrs,new T.ShaderMaterial({uniforms,vertexShader:facadeVertex,fragmentShader:enhanceFacade(facadeFragment)})))
  // Thin lane markings and pools from a repeating sequence of streetlights.
  const street=new T.Mesh(new T.PlaneGeometry(320,440).rotateX(-Math.PI/2),new T.ShaderMaterial({
    vertexShader:`varying vec2 p;void main(){
      p=position.xz;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
    }`,
    fragmentShader:`varying vec2 p;void main(){
      vec2 l=vec2(abs(p.x)-7.5,mod(p.y-30.2+11.4,22.8)-11.4);
      vec3 dark=vec3(.025,.033,.046)*(1.-.13*cos(p.x*3.19));
      vec3 c=dark+vec3(.153,.084,.04)*exp(-dot(l,l)*.069);
      c+=vec3(.74,.47,.155)*(1.-smoothstep(.041,.047+fwidth(p.x),abs(abs(p.x)-.12)));
      gl_FragColor=vec4(c,1.);
      #include <colorspace_fragment>
    }`
  }))
  city.add(street)
  for(const [color,rows] of boxes){
    const mesh=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshBasicMaterial({color}),rows.length)
    rows.forEach((m,i)=>mesh.setMatrixAt(i,m))
    city.add(mesh)
  }
  createFoliage({T,city,trees:[...trees,...shrubs],ground:.135,lamps})
  // Capture the static district before introducing traffic. Share the lower
  // facade probe with the cars and supply another probe near the approach.
  function capture(y,z){
    const target=new T.WebGLCubeRenderTarget(256,{generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter})
    const probe=new T.CubeCamera(.3,2400,target)
    probe.position.set(0,y,z)
    probe.update(web,city)
    return target.texture
  }
  uniforms.lowEnv.value=capture(6,-31)
  uniforms.highEnv.value=capture(78,-31)
  uniforms.hasEnv.value=true
  const probes={a:uniforms.lowEnv.value,b:capture(1.5,12),start:-31,end:12}
  const move=createVehicles({T,city,vehicles,probes})
  move(1)
  const shots=[]
  for(const [name,eye,aim,fov] of [
    ['street',[-.68,2.5,23.5],[1.24,5.3,-16],46],
    ['glass',[10,25,18],[17,13,-17],53]
  ]){
    const camera=new T.PerspectiveCamera(fov,width/height,.15,2400)
    camera.position.set(...eye);camera.lookAt(...aim)
    web.render(city,camera)
    const gl=web.getContext()
    if(gl.isContextLost() || gl.getError())throw Error('WebGL error')
    const {calls,triangles}=web.info.render
    const canvas=document.createElement('canvas')
    canvas.width=width;canvas.height=height
    const ctx=canvas.getContext('2d')
    ctx.filter='contrast(112%) saturate(110%)'
    ctx.drawImage(web.domElement,0,0)
    const falloff=ctx.createRadialGradient(width/2,height/2,285,width/2,height/2,982)
    falloff.addColorStop(0,'#050d1900');falloff.addColorStop(1,'#060d1d68')
    ctx.fillStyle=falloff;ctx.fillRect(0,0,width,height)
    shots.push({name,eye,aim,fov,calls,triangles,png:canvas.toDataURL().split(',')[1]})
  }
  return {scene:'Harbor Point | fictional promenade',width,height,buildings,vehicles:vehicles.length,
    trees:trees.length,shrubs:shrubs.length,lamps:lamps.length,probes:3,three:T.REVISION,shots}
}
const imports=`
  import * as T from 'three'
  import {createVehicles} from './renderer/vehicles.mjs'
  import {createFoliage} from './renderer/foliage.mjs'
  import {facadeVertex,facadeFragment} from './renderer/district-facade.mjs'
  import {enhanceFacade} from './renderer/architectural-glass.mjs'
`
const bundle=await build({stdin:{contents:imports+'window.capture='+promenade.toString(),resolveDir:root},
  alias:{three:resolve(deps,'three/build/three.module.js')},bundle:true,write:false,format:'iife',target:'es2022'})
mkdirSync(dirname(out),{recursive:true})
mkdirSync(out)
const args=['--disable-background-networking','--disable-sync','--disable-extensions','--ignore-gpu-blocklist','--enable-gpu']
if(process.platform==='darwin')args.push('--use-angle=metal')
const browser=await gameBrowser.launch(chromium,{args,headless:true,...(process.env.CW_CHROME?{executablePath:process.env.CW_CHROME}:{channel:'chrome'})})
try{
  const page=await browser.newPage({offline:true,serviceWorkers:'block'}),errors=[]
  page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('Unexpected network request')})
  page.on('pageerror',e=>errors.push(String(e)))
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
  await page.addScriptTag({content:bundle.outputFiles[0].text})
  const stats=await page.evaluate(()=>window.capture())
  assert.deepEqual(errors,[])
  for(const shot of stats.shots) {
    const bytes=Buffer.from(shot.png,'base64')
    assert(bytes.length>10000&&shot.triangles>0,'Empty output')
    delete shot.png
    shot.sha256=createHash('sha256').update(bytes).digest('hex')
    writeFileSync(resolve(out,shot.name+'.png'),bytes,{flag:'wx'})
  }
  writeFileSync(resolve(out,'stats.json'),JSON.stringify(stats,null,2)+'\n',{flag:'wx'})
  console.log(stats)
}finally{await browser.close()}
