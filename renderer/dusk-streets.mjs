import {createGrove,tidalWater} from './dusk-nature.mjs'
const glsl=`
varying vec3 at;
varying vec3 meta; uniform vec3 lightDir;
float rnd(vec2 p){
 vec3 v=fract(p.xyx*vec3(.1537,.1739,.1751));
 v+=dot(v.zxy,v+21.48);
 return fract((v.x+v.z)*v.y);
}
float grid(float x,float r){
 float g=max(fwidth(x),.001);
 return mix(1.-smoothstep(r-.5*g,r+.5*g,abs(fract(x+.5)-.5)),r*2.,smoothstep(.4,1.1,g));
}
vec3 air(vec3 x,float rate){
 vec3 v=normalize(at-cameraPosition);
 float d=distance(at,cameraPosition);
 float glow=pow(max(0.,dot(v,lightDir)),7.);
 vec3 mist=mix(vec3(.062,.091,.148),vec3(.236,.135,.134),glow);
 return mix(mist,x,exp(-d*rate));
}`
function batch(T,city,name,pos,info,body,uniforms={}){
 const geo=new T.BufferGeometry()
 geo.setAttribute('position',new T.Float32BufferAttribute(pos,3))
 geo.setAttribute('spec',new T.Float32BufferAttribute(info,3))
 const mat=new T.ShaderMaterial({uniforms:{lightDir:{value:city.userData.sun},...uniforms},side:T.DoubleSide,vertexShader:`
 attribute vec3 spec;
 varying vec3 at;
 varying vec3 meta; uniform vec3 lightDir;
 void main(){at=position;meta=spec;gl_Position=projectionMatrix*viewMatrix*vec4(at,1.);}`,
 fragmentShader:glsl+body+`
 gl_FragColor=vec4(max(col,vec3(.0001)),1.);
 #include <colorspace_fragment>
 }`})
 const mesh=new T.Mesh(geo,mat);mesh.name=name;city.add(mesh)
 return mesh
}
function streets({T,city,stage},clock,field){

 const pos=[],info=[]
 for(const [w,path,elev] of stage.roads){
  let dist=0
  for(let i=1;i<path.length;i++){
   const [x,z]=path[i-1],[a,b]=path[i]
   const len=Math.hypot(x-a,b-z)
   if(len<.1)continue
   const u=(a-x)/len, v=(b-z)/len
   const D=w*.5+.82
   for (const [along,sign] of [[0,-1],[1,-1],[0,1],[0,1],[1,-1],[1,1]]){
    pos.push(x+u*len*along-v*D*sign,(elev||0)+.22+w*.025,-z-v*len*along-u*D*sign)
    info.push(dist+along*len,sign*D,w)
   }
   dist+=len
  }
 }
 batch(T,city,'Asphalt',pos,info,`
 uniform float clock;
 uniform sampler2D roof;
 void main(){
  float along=meta.x;
  float halfRoad=meta.z*.5;
  float crossD=abs(meta.y);
  float margin=halfRoad-crossD;
  float aa=max(fwidth(meta.y)*.52,.04);
  float edge=1.-smoothstep(.09-aa,.09+aa,abs(margin-.44));
  float split=1.-smoothstep(.07-aa,.07+aa,crossD);
  float lane=1.-smoothstep(.044-aa,.044+aa,abs(crossD-halfRoad*.5));
  float arterial=smoothstep(5.,12.,meta.z);
  float paint=step(7.,meta.z)*(.69*edge+.54*split+.61*lane*grid(along/8.,.21));
  float stone=rnd(floor(at.xz*2.));
  vec3 col=mix(vec3(.012,.015,.024),vec3(.028,.034,.045),stone);
  col+=vec3(.26,.215,.15)*paint;
  col=mix(col,vec3(.072,.083,.095),1.-smoothstep(-aa,aa,margin));
  float right=step(0.,meta.y);
  float move=(right-.5)*2.;
  float trail=along-clock*move*12.+right*7.;
  float group=floor(trail/31.);
  float shift=rnd(vec2(group,floor(meta.z)+right*19.));
  float car=1.-smoothstep(1.,3.5+aa,abs(mod(trail,31.)-4.-shift*18.));
  float beam=abs(crossD-halfRoad*.51);
  float light=1.-smoothstep(.4,.99+aa,beam);
  vec3 lamp=mix(vec3(2.3,.285,.04),vec3(1.85,1.42,.90),right);
  float bloom=exp(-beam*.82)*exp(-abs(mod(trail,31.)-4.-shift*18.)*.108);
  col+=lamp*.68*(car*light+.41*bloom)*arterial*(.45+shift)*step(.083,shift);
  col+=vec3(1.04,.38,.072)*arterial*(.15*exp(-abs(margin-.55))+.18*exp(-abs(crossD)));

  float pole=mod(along,33.)-16.5;
  vec2 delta=vec2(pole,margin+.33);
  col+=vec3(1.,.423,.092)*(exp(-length(delta)*.14)*.24+2.9*exp(-length(delta)*1.44))*arterial;
  col+=vec3(.039,.016,.004)*arterial;
  if(meta.z<3.8)col*=.61;
  col=air(col,.00026);
 `,{clock,roof:{value:field}})
}

function landscape({T,city,stage,sun},heightMap){
 const atmospheric=stage.optics?.atmosphere===true
 const contact={value:null}
 city.userData.treeContact=contact
 const land=city.getObjectByName('land').material
 land.uniforms={heights:{value:heightMap},lightDir:{value:sun}}
 if(atmospheric)land.uniforms.contact=contact
 land.fragmentShader=`varying vec3 at;
 uniform sampler2D heights; uniform vec3 lightDir;
 ${atmospheric?'uniform sampler2D contact;':''}
 float roof(vec2 p){if(max(abs(p.x),abs(p.y))>2045.)return 0.; return texture2D(heights,p/4096.+.5).r;}
 float h(vec2 p){vec3 q=fract(p.xyx*vec3(.173,.108,.115));q+=dot(q,q.yzx+21.9);return fract((q.x+q.y)*q.z);}
 void main(){
  vec2 v=at.xz;
  float d=length(v);
  float a=pow(max(0.,dot(normalize(at-cameraPosition),lightDir)),7.);
  vec3 fog=mix(vec3(.062,.091,.148),vec3(.236,.135,.134),a);
  vec3 surface=mix(vec3(.012,.02,.026),vec3(.05,.052,.061),h(floor(v*.079)));
  ${stage.optics?`
  vec2 paving=mat2(.961,.276,-.276,.961)*v;
  vec2 courses=paving*vec2(.45,.93);
  vec2 edge=abs(fract(courses)-.5);
  vec2 line=smoothstep(vec2(.46)-.5*fwidth(courses),vec2(.5)+fwidth(courses),edge);
  float seams=max(line.x,line.y)*(1.-smoothstep(.1,.85,length(fwidth(courses))));
  float slabs=h(floor(courses))-.5;
  surface=vec3(.065,.069,.073)*(.91+.12*h(floor(paving*.105))+.21*slabs-.28*seams);
  `:''}
  surface*=.84+.32*h(floor(v*1.2));
  float shade=0.;
  for(int i=0;i<6;i++){
    float b=float(i)*1.047;
    vec2 dx=vec2(cos(b),sin(b));
    shade+=.11*smoothstep(.001,.026,roof(v+dx*6.))+.07*smoothstep(.002,.032,roof(v+dx*19.));
  }
  surface*=max(.2,1.-shade);
  ${atmospheric?'surface*=1.-.67*texture2D(contact,v/4096.+.5).r;':''}
  surface+=vec3(.40,.18,.065)*pow(h(floor(v*vec2(.28,.61))),18.)*smoothstep(1480.,2390.,d);
  vec3 color=mix(fog,surface,exp(-distance(at,cameraPosition)*.00026));
  color=mix(color,mix(vec3(.136,.196,.29),vec3(.56,.305,.186),a),smoothstep(3200.,12500.,d));
  gl_FragColor=vec4(color,1.);
  #include <colorspace_fragment>
 }`
 land.needsUpdate=true
 const trees=[]
 let seed=91
 function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
 const avoidBuildings=(x,z)=>heightMap.image.data[Math.floor(z*.5+1024)*2048+Math.floor(x*.5+1024)]
 const occupied=atmospheric?new Uint8Array(1024*1024):null
 function canopy(x,z,r){
  if(Math.abs(x)>2000||Math.abs(z)>2000||avoidBuildings(x,z)||wet[index(x,z)])return
  if(atmospheric){
   const id=index(x,z)
   if(occupied[id]||mask[id])return
   const shore=wet[id+2]||wet[id-2]||wet[id+2048]||wet[id-2048]
   if(shore&&rand()<.36)return
   occupied[id]=1
   const cluster=Math.sin(x*.036-z*.017)*Math.cos(z*.071+x*.046)
   trees.push([x,z,r*(shore?.56:.86)*(.88+.32*rand()+.24*cluster),rand()])
  }else trees.push([x,z,r*(.79+.37*rand()),rand()])
 }
 const mask=new Uint8Array(1024*1024),wet=new Uint8Array(1024*1024)
 function index(x,z){return (512+Math.floor(z*.25))*1024+512+Math.floor(x*.25)}
 for(const [p,faces] of stage.water)for(const [ia,ib,ic] of faces){
  const [a,b,c]=[p[ia],p[ib],p[ic]]
  for(let y=Math.max(-2020,Math.floor(Math.min(a[1],b[1],c[1])/4)*4+2);y<=Math.min(2020,Math.max(a[1],b[1],c[1]));y+=4){
   const ends=[]
   for(const [v,w]of [[a,b],[b,c],[c,a]])if((v[1]>y)!==(w[1]>y))ends.push(v[0]+(w[0]-v[0])*(y-v[1])/(w[1]-v[1]))
   if(ends.length===2)for(let x=Math.max(-2020,Math.floor(Math.min(...ends)/4)*4);x<Math.min(2020,Math.max(...ends)+4);x+=4)wet[index(x,-y)]=1
  }
 }
 // Exclude carriageways from the park scatter and lateral planting.
 for(const [w,path] of stage.roads)for(let i=1;i<path.length;i++){
  const [x,y]=path[i-1],[a,b]=path[i],d=Math.hypot(a-x,b-y)
  for(let j=0;j<d;j+=2){
   if(Math.abs(x+j*(a-x)/d)>2010||Math.abs(-y-j*(b-y)/d)>2010)continue
   const xx=x+j*(a-x)/d,zz=-y-j*(b-y)/d,r=w*.5+1
   for(let u=-r;u<=r;u+=2)for(let v=-r;v<=r;v+=2)if(u*u+v*v<=r*r)mask[index(xx+u,zz+v)]=1
  }
 }
 for(const [w,path,elevation]of stage.roads)if(w>=6&&(!atmospheric||!elevation)){
  for(let i=1;i<path.length;i++){
   const [x,y]=path[i-1],[a,b]=path[i],d=Math.hypot(a-x,b-y)
   if(d<5)continue
   for(let j=4;j<d-3;j+=7+rand()*6)for(const side of [-1,1]){
    const spread=side*(w*.5+4+rand()*(atmospheric?2.8:1.5))
    const s=atmospheric?j+(rand()-.5)*6:j
    const xx=x+(s*(a-x)-spread*(b-y))/d,zz=-y-(s*(b-y)+spread*(a-x))/d
    if(!mask[index(xx,zz)]&&rand()>.18)canopy(xx,zz,2.1+rand()*2.7)
   }
  }
 }
 for(const [p,faces,rings,kind] of stage.parks){
  if(kind==='sports'||kind==='grass')continue
  if(atmospheric){
   // Sample area, not rows. The triangulation already excludes mapped holes.
   const step=kind==='forest'?6.65:kind==='wetland'?12.4:9.3
   for(const [ia,ib,ic] of faces){
    const [a,b,c]=[p[ia],p[ib],p[ic]]
    const area=.5*Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))
    const count=Math.min(55000,Math.floor(rand()+area/(step*step)))
    for(let i=0;i<count;i++){
     const u=Math.sqrt(rand()),v=rand()*u
     const x=a[0]*(1-u)+b[0]*(u-v)+c[0]*v
     const z=-a[1]*(1-u)-b[1]*(u-v)-c[1]*v
     const gap=Math.sin(x*.057+z*.029)+Math.cos(z*.036-x*.019)
     if(gap>1.23&&rand()>.32)continue
     canopy(x,z,kind==='wetland'?.65+rand()*1.2:2.37+rand()*(kind==='forest'?4.6:3.81))
    }
   }
   continue
  }
  const poly=[...rings[0],rings[0][0]]
  let lo=Infinity,hi=-Infinity
  for(const [x,y] of poly){lo=Math.min(lo,y);hi=Math.max(hi,y)}
  for(let y=Math.max(-1800,lo);y<Math.min(1800,hi);y+=8.4){
   const cuts=[]
   for(let i=1;i<poly.length;i++){
    const [x,z]=poly[i-1],[a,b]=poly[i]
    if((z>y)!==(b>y))cuts.push(x+(a-x)*(y-z)/(b-z))
   }
   cuts.sort((a,b)=>a-b)
   for(let i=1;i<cuts.length;i+=2)for(let x=cuts[i-1];x<cuts[i];x+=8){
    const xx=x+rand()*6,zz=-y+rand()*5
    if(!mask[index(xx,zz)]&&rand()>.2)canopy(xx,zz,2.45+rand()*4.6)
   }
  }
 }
 if(atmospheric){
  contact.value=createGrove({T,city,sun},trees,heightMap)
  return trees.length
 }
 if(!trees.length)return 0
 const geo=new T.IcosahedronGeometry(1,stage.optics?1:0)
 const mat=new T.ShaderMaterial({uniforms:{lightDir:{value:sun}},vertexShader:`
 varying vec3 at,n;
 varying vec3 shade;
 void main(){
   vec3 crown=position*(1.+.153*sin(instanceMatrix[3].x*12.+position.y*31.+position.z*9.));
   at=(instanceMatrix*vec4(crown,1.)).xyz;
   n=position;
   shade=instanceColor;
   gl_Position=projectionMatrix*viewMatrix*vec4(at,1.);
 }`,fragmentShader:`
 varying vec3 at,n,shade;uniform vec3 lightDir;
 void main(){
  vec3 norm=normalize(n+vec3(.18*sin(4.7*at.z),.12*sin(3.9*at.x),.13*cos(3.9*at.y)));
  float hot=pow(max(0.,dot(norm,lightDir+vec3(0.,.12,0.))),2.);
  vec3 base=shade*(.48+.41*norm.y)*(.65+.46*fract(sin(dot(floor(at*1.7),vec3(15.6,3.4,8.7)))*4375.15))+vec3(.113,.066,.015)*hot;
  ${stage.optics?`
   float r=dot(floor(at*3.7),vec3(8.91,22.83,32.41));
   float leaf=fract(sin(r)*45164.523);
   float clusters=sin(at.x*1.63+at.y*.73)*sin(at.z*1.1+at.x*.62);
   base*=.78+.49*leaf+.29*clusters;
   base+=vec3(.085,.128,.028)*smoothstep(.71,.98,leaf)*max(.0,norm.y)*hot;
  `:''}
  vec3 mist=mix(vec3(.062,.091,.148),vec3(.236,.135,.134),pow(max(0.,dot(normalize(at-cameraPosition),lightDir)),7.));
  gl_FragColor=vec4(mix(mist,base,exp(-distance(cameraPosition,at)*.00029)),1.);
  #include <colorspace_fragment>
 }`})
 const mesh=new T.InstancedMesh(geo,mat,trees.length)
 const m=new T.Matrix4(),color=new T.Color()
 for(const [i,[x,z,r,t]]of trees.entries()){
  m.makeScale(r,r*(1.04+.44*t),r*.94);m.setPosition(x,r*1.21,z)
  mesh.setMatrixAt(i,m)
  mesh.setColorAt(i,color.setRGB(.014+.029*t,.026+.046*t,.019+.017*t))
 }
 mesh.name='Street and park canopy';city.add(mesh)
 return trees.length
}

// Shore lines may run either way. A symmetrical coping keeps the mapped
// centreline fixed. Adjacent segments share a normal even at the loop seam.
function revetment(path,banks,bankinfo){
 const last=path.length-1
 if(last<1)return
 const closed=path[0][0]===path[last][0]&&path[0][1]===path[last][1]
 function tangent(i,j){
   const x=path[j][0]-path[i][0],y=path[j][1]-path[i][1]
   const length=Math.hypot(x,y)||1
   return [x/length,y/length]
 }
 let along=0,previous
 const section=[[-1.2,.01],[-.35,.87],[.35,.87],[1.2,.01]]
 for(let i=0;i<=last;i++){
   const [x,y]=path[i]
   if(i)along+=Math.hypot(x-path[i-1][0],y-path[i-1][1])
   const a=i?tangent(i-1,i):closed?tangent(last-1,last):[0,0]
   const b=i<last?tangent(i,i+1):closed?tangent(0,1):[0,0]
   let u=a[0]+b[0],v=a[1]+b[1]
   if(Math.hypot(u,v)<.001)[u,v]=a
   const k=1/(Math.hypot(u,v)||1)
   const current=section.map(([offset,h])=>[x+offset*v*k,h,-y+offset*u*k,along,offset])
   if(i)for(let j=0;j<3;j++){
     for(const [east,h,south,arc,offset] of [previous[j],current[j],current[j+1],previous[j],current[j+1],previous[j+1]]){
       banks.push(east,h,south)
       bankinfo.push(arc,offset,j-1)
     }
   }
   previous=current
 }
}

const bankShader=`void main(){
   float top=1.-abs(meta.z);
   float row=at.y*3.45;
   vec2 course=vec2(meta.x*1.29+.45*floor(row),row);
   float chip=rnd(floor(course));
   float width=max(fwidth(meta.x)*1.29,fwidth(row));
   vec2 edge=abs(fract(course)-.5);
   float seam=smoothstep(.423,.5,max(edge.x,edge.y));
   float stone=(.58+.61*chip-.29*seam)*(1.-top)+top*1.24;
   float tone=mix(stone,1.+.14*top,smoothstep(.14,1.,width));
   float wet=smoothstep(.12,.55,at.y+.065*sin(.87*meta.x));
   vec3 base=mix(vec3(.026,.033,.03),vec3(.138,.118,.101),wet);
   vec3 n=normalize(cross(dFdx(at),dFdy(at)));
   base*=.72+.6*max(.0,dot(n.y<0.?-n:n,lightDir));
   float lamp=abs(mod(meta.x+6.,23.)-11.5);
   float radius=.42+.34*fwidth(meta.x);
   vec3 col=air(base*tone+vec3(.55,.25,.08)*exp(-lamp/radius)/radius*wet,.00029);
 `

// Real shore polygons. Mirrored camera samples the same city for every shot.
export function surfaces(args,heightMap){
 const {T,scene,city,stage,renderer,sun}=args
 const land=new T.Mesh(new T.PlaneGeometry(30000,30000),new T.ShaderMaterial({
   vertexShader:'varying vec3 at; void main(){at=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(at,1.);}'
 }))
 if(stage.optics?.atmosphere===true)Object.assign(land.material,{polygonOffset:true,polygonOffsetFactor:0,polygonOffsetUnits:2})
 land.rotation.x=-Math.PI/2;land.name='land';city.add(land);city.userData.sun=sun
 const clock={value:0}
 streets(args,clock,heightMap)
 const trees=landscape(args,heightMap)
 const p=[],meta=[]
 for(const [pts,faces,,kind]of stage.parks)for(const f of faces)for(const i of f){
  p.push(pts[i][0],.044,-pts[i][1]);meta.push(kind==='sports'?1:0,0,0)
 }
 const atmospheric=stage.optics?.atmosphere===true
 const green=batch(T,city,'Planted areas',p,meta,atmospheric?`
   uniform sampler2D contact;
   void main(){
   vec2 v=at.xz;
   float shade=texture2D(contact,v/4096.+.5).r;
   float d=length(cameraPosition-at);
   float varTone=(.82+.24*rnd(floor(v*.48))+.12*sin(v.x*.35)*cos(v.y*.46));
   vec3 col=air(vec3(.025,.05,.03)*varTone*(1.-.63*shade),.00027);
   col+=meta.x*vec3(.005,.016,.007);`:`void main(){
   vec3 col=air(mix(vec3(.009,.026,.018),vec3(.025,.061,.037),rnd(floor(at.xz*.33)))*(.75+.25*rnd(floor(at.xz*.061))),.00029);
   col+=meta.x*vec3(.005,.016,.007);`,atmospheric?{contact:city.userData.treeContact}:{})
 const W=[],info=[]
 const mirrorY=atmospheric&&stage.water.length&&stage.water.every(w=>w[2]==='water') ? .114 : .094
 for(const [pts,ff,type]of stage.water)for(const f of ff)for(const i of f){
  W.push(pts[i][0],type==='sea'?.094:.114,-pts[i][1]);info.push(type==='sea'?1:0,0,0)
 }
 const matrix=new T.Matrix4(),mirror=new T.PerspectiveCamera()
 const target=new T.WebGLRenderTarget(960,540,{type:T.HalfFloatType,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter})
 const water=batch(T,city,'Tidal surface',W,info,atmospheric?tidalWater:`
 uniform mat4 vp;
 uniform sampler2D reflection;
 uniform float clock;
 uniform bool ready;
 float surf(vec2 p){
  vec2 a=floor(p),b=fract(p);
  b=b*b*(3.-2.*b);
  return mix(mix(rnd(a),rnd(a+vec2(1,0)),b.x),mix(rnd(a+vec2(0,1)),rnd(a+1.),b.x),b.y);
 }
 void main(){
  vec3 v=normalize(cameraPosition-at);
  vec4 coord=vp*vec4(at,1.);
  vec2 uv=.5+.5*coord.xy/max(.001,coord.w);
  float d=length(cameraPosition-at);
  vec2 p=at.xz*mat2(.88,.48,-.48,.88);
  float a=surf(p*vec2(.29,1.32)+clock*.18)-.5;
  float b=surf(p*vec2(.38,2.5)-clock*.32)-.5;
  float c=surf(p*vec2(.033,.24)+.12*clock)-.5;
  float rough=mix(.56,1.,meta.x);
  float detail=(a*.74+b*.38+c*.56)*rough;
  vec2 waterOffset=vec2(.004*a+.002*c,detail*.033)*mix(1.,.3,smoothstep(200.,2300.,d));
  vec3 refl=ready?texture2D(reflection,clamp(uv+waterOffset,.001,.999),-.45).rgb:vec3(.13,.15,.20);
  float spec=pow(max(.0,dot(normalize(vec3(-v.x,v.y+detail*.14,-v.z)),lightDir)),610.);
  float fres=.26+.66*pow(1.-max(.0,v.y),3.);
  vec3 col=mix(vec3(.009,.024,.046),refl*vec3(.68,.75,.82),fres);
  col+=vec3(1.,.51,.26)*spec*(.1+1.82*smoothstep(.03,.36,detail))*smoothstep(.03,.30,refl.r);
  col*=1.+detail*.32;
  col=air(col,.000135);
 `,{ready:{value:false},vp:{value:matrix},clock,reflection:{value:target.texture}})
 const banks=[],bankinfo=[]
 if(atmospheric)for(const path of stage.coast)revetment(path,banks,bankinfo)
 else for(const path of stage.coast)for(let i=1;i<path.length;i++){
  const [x,y]=path[i-1],[a,b]=path[i],d=Math.hypot(x-a,y-b)
  if(d<.01)continue
  for(const [t,h]of [[0,-1],[1,-1],[0,1],[1,-1],[1,1],[0,1]]){
   banks.push(x+(a-x)*t+h*1.2*(b-y)/d,.28,-y-(b-y)*t+h*1.2*(a-x)/d)
   bankinfo.push(h,0,0)
  }
 }
 batch(T,city,'Shore edge',banks,bankinfo,atmospheric?bankShader:`void main(){vec3 col=air(vec3(.19,.135,.087)+vec3(2.9,1.34,.46)*pow(rnd(floor(at.xz*.43)),10.),.00029);`)
 function reflect(cam,full){
  water.material.uniforms.ready.value=false
  if(!W.length||cam.position.y<.4)return
  const size=full?Math.min(renderer.domElement.width,2280):848
  target.setSize(size,Math.max(1,Math.round(size/cam.aspect)))
  mirror.copy(cam)
  const v=new T.Vector3()
  cam.getWorldDirection(v)
  mirror.position.y=2*mirrorY-cam.position.y
  v.y=-v.y;mirror.up.set(0,-1,0)
  mirror.lookAt(v.add(mirror.position));mirror.updateMatrixWorld()
  matrix.multiplyMatrices(mirror.projectionMatrix,mirror.matrixWorldInverse)
  const previous=renderer.getRenderTarget?.()??null
  const visible=[water.visible,land.visible,green.visible]
  water.visible=land.visible=green.visible=false
  try{
   renderer.setRenderTarget(target)
   renderer.render(scene,mirror)
  }finally{
   [water.visible,land.visible,green.visible]=visible
   renderer.setRenderTarget(previous)
  }
  water.material.uniforms.ready.value=true
 }
 return {water,reflect,clock,trees}
}
