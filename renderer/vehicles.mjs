// Metric Y-up. Local +Z is the nose. No random draws or mutable clock.
export function vehicleCenter({x,y,z,v}, seconds, slope=0) {
  return [x+v*seconds*slope, y, z+v*seconds]
}

// Height, half-width, rear and front stations in metres, corner exponent.
export function vehicleProfile(tall=false) {
  const roof=tall ? 1.65 : 1.435
  return [
    [.145,.806,-2.015,2.025,.31],
    [.224,.897,-2.17,2.16,.258],
    [.40,.924,-2.22,2.215,.272],
    [.615,.932,-2.207,2.219,.235],
    [.712,.931,-2.202,2.193,.23],
    [.773,.921,-2.184,2.13,.261],
    [.835,.91,-2.145,1.89,.28],
    [.90,.884,-2.084,1.39,.274],
    [.944,.867,tall?-2.047:-1.834,1.21,.294],
    [1.00,.848,tall?-2.01:-1.63,1.087,.31],
    [roof-.151,.753,tall?-1.853:-1.14,.574,.346],
    [roof-.062,.696,tall?-1.74:-.99,.426,.36],
    [roof-.017,.607,tall?-1.61:-.846,.264,.396],
    [roof,.428,tall?-1.45:-.62,.12,.43],
  ]
}

function coach(T,tall,taxi) {
  const p=[],indices=[],kinds=[],cols=[]
  const put=(x,y,z,m,c)=>{
    p.push(x,y,z)
    kinds.push(m)
    cols.push(c.r,c.g,c.b)
  }
  const white=new T.Color(0xffffff)
  const steps=40
  const pow=(x,a)=>Math.sign(x)*Math.abs(x)**a
  const rows=vehicleProfile(tall)
  for (const [j,[h,w,back,front,a]] of rows.entries()) {
    for(let i=0;i<steps;i++){
      const phi=i*Math.PI*2/steps
      const v=j*steps+i,u=j*steps+(i+1)%steps
      put(w*pow(Math.cos(phi),a),h,(back+front+(front-back)*pow(Math.sin(phi),a))*.5,0,white)
      if(j)indices.push(v-steps,v,u,u,u-steps,v-steps)
    }
  }
  const last=(rows.length-1)*steps
  for(let i=1;i<steps-1;i++)indices.push(last,last+i+1,last+i,0,i,i+1)
  const box=new T.BoxGeometry()
  function add(geo,x,y,z,w,h,l,ang,c,m=1){
    const base=p.length/3, a=geo.attributes.position
    const color=new T.Color(c),cos=Math.cos(ang),sin=Math.sin(ang)
    for(let i=0;i<a.count;i++){
      const dx=a.getX(i)*w,dz=a.getZ(i)*l
      put(x+cos*dx+sin*dz,y+h*a.getY(i),z+cos*dz-sin*dx,m,color)
    }
    for(const i of geo.index.array)indices.push(i+base)
  }
  const trim=(...args)=>add(box,...args)
  const black=0x10161c,silver=0xb6c3cd,whiteLed=0xe1f1ff
  const roof=rows.at(-1)[0]
  // The front grille, valance, plate and rear lip sit independently of the cabin.
  trim(0,.373,2.21,1.32,.178,.037,0,black)
  trim(0,.589,2.215,.964,.125,.026,0,0x172532)
  trim(0,.386,-2.208,1.53,.118,.04,0,black)
  trim(0,.802,-2.171,1.32,.033,.052,0,0x6e1014)
  trim(0,.872,-2.135,1.50,.023,.058,0,silver)
  if(tall)trim(0,roof-.05,-1.776,1.392,.061,.193,0,black)
  if(taxi){
    trim(0,roof+.041,-.025,.598,.113,.219,0,0xd5ebf1,2)
    trim(0,roof+.046,-.14,.475,.061,.016,0,0x156379)
  }
  const tyre=new T.CylinderGeometry(.329,.329,.228,24).rotateZ(Math.PI/2)
  const rim=new T.CylinderGeometry(.215,.215,.025,24).rotateZ(Math.PI/2)
  const arch=new T.CylinderGeometry(.378,.378,.016,24).rotateZ(Math.PI/2)
  for(const side of [-1,1]){
    trim(0,.554,2.228*side,.478,.145,.03,0,black)
    trim(0,.554,2.249*side,.444,.122,.016,0,taxi?0x64cb9c:0x2962ab)
    trim(.878*side,1.042,.683,.174,.045,.055,0,black)
    trim(.972*side,1.086,.667,.19,.095,.145,.25*side,0x5f788f)
    trim(.972*side,1.073,.59,.156,.07,.012,.25*side,silver)
    trim(.918*side,.217,0,.033,.065,2.083,0,black)
    if(tall)trim(.565*side,roof+.012,-.666,.052,.069,1.687,0,0x536470)
    for(const end of [-1,1]){
      const z=end*1.373
      add(arch,.684*side,.385,z,1,1,1,0,0x0e1116,3)
      add(tyre,.811*side,.329,z,1,1,1,0,0x12151b,3)
      add(rim,.922*side,.329,z,1,1,1,0,silver,4)
      trim(.93*side,.797,end*.525-.268,.023,.031,.178,0,silver)
      // Wrap the optics around the fenders. A dark recess remains visible
      // below the emitting strip even from a raised viewpoint.
      const front=end>0,col=front?whiteLed:0xff2815
      const z0=front?2.177:-2.186, angle=end*side*.192
      trim(.621*side,.692,z0,.485,.13,.08,angle,front?black:0x801019)
      trim(.624*side,.726,z0+end*.043,.454,.05,.037,angle,col,2)
      trim(.718*side,.675,z0+end*.03,.217,.058,.048,angle,front?0xfbfdff:0xff5b2a,2)
      trim(.843*side,.707,end*2.052,.225,.078,.035,end*side*1.105,col,2)
      trim(.723*side,.339,end*2.181,.136,.032,.036,angle,front?0x9fb5c5:0xd92d1a)
    }
  }
  for(const g of [box,tyre,rim,arch])g.dispose()
  const body=new T.BufferGeometry()
  body.setAttribute('position',new T.Float32BufferAttribute(p,3))
  body.setAttribute('kind',new T.Float32BufferAttribute(kinds,1))
  body.setAttribute('tint',new T.Float32BufferAttribute(cols,3))
  body.setIndex(indices)
  body.computeVertexNormals()
  return body
}

const surfaceVertex=`
attribute float kind;
attribute vec3 tint;
attribute float travel;
varying vec3 P,W,N,C,paint;
varying float mode,spin;
uniform float clockSec;
void main(){
  P=position; C=tint; mode=kind; paint=instanceColor;
  spin=clockSec*travel/.329;
  mat4 M=modelMatrix*instanceMatrix;
  W=(M*vec4(position,1.)).xyz;
  N=mat3(M)*normal;
  gl_Position=projectionMatrix*viewMatrix*vec4(W,1.);
}`
const surfaceFragment=`
varying vec3 P,W,N,C,paint;
varying float mode,spin;
float stripe(float d,float halfWidth){
  float aa=max(.0009,.55*fwidth(d));
  return 1.-smoothstep(halfWidth-aa,halfWidth+aa,abs(d));
}
#if ROAD_PROBES == 1
uniform samplerCube roadA,roadB;
uniform vec2 roadRange;
#endif
vec3 environment(vec3 r){
  #if ROAD_PROBES == 1
  float blend=smoothstep(roadRange.x,roadRange.y,W.z);
  float lod=clamp(1.22+log2(1.+length(cameraPosition-W)*.024),1.22,4.4);
  vec3 view=mix(textureLod(roadA,r,lod).rgb,textureLod(roadB,r,lod).rgb,blend);
  return min(vec3(1.62),view)*.9+vec3(.016,.027,.046);
  #else
  float u=r.x*4.6+r.z*3.2;
  float h=.27+.17*sin(u*3.)+.077*cos(u*6.);
  vec3 sky=mix(vec3(.77,.49,.38),vec3(.155,.248,.48),smoothstep(.08,.86,r.y));
  vec3 block=mix(vec3(.018,.026,.048),vec3(.107,.155,.218),smoothstep(-.22,.43,r.y));
  block+=vec3(.18,.109,.058)*pow(max(0.,cos(u*4.)),9.);
  vec3 reflection=mix(block,sky,smoothstep(h-.026,h+.043,r.y));
  return reflection+vec3(.97,.57,.26)*pow(max(0.,dot(r,normalize(vec3(.81,.27,-.5)))),42.);
  #endif
}
void main(){
  vec3 n=normalize(N),v=normalize(cameraPosition-W);
  vec3 r=reflect(-v,n);
  float edge=pow(1.-max(0.,dot(n,v)),3.);
  float x=abs(P.x),y=P.y,z=P.z;
  vec2 wheel=vec2(abs(z)-1.373,y-.329);
  float radius=length(wheel);
  float light=.235+.39*max(0.,n.y)+.094*n.x-.05*n.z;
  vec3 color=C*light;
  if(mode<.5){
    if(x>.745&&radius<.369)discard;
    float roof=TALL==1?1.65:1.435;
    float side=smoothstep(.43,.76,abs(n.x));
    float belt=.963-.042*z*side;
    vec3 base=paint;
    #if TAXI == 1
      base=mix(vec3(.015,.22,.62),vec3(.51,.57,.63),smoothstep(.68,.712,y));
    #endif
    vec3 refl=environment(r);
    float upper=smoothstep(.32,.78,y);
    color=base*light*(.58+.42*upper)+refl*(.084+.41*edge+.092*upper);
    color+=stripe(y-.807-.021*z,.011)*side*vec3(.17,.16,.146);
    color*=1.-.43*side*max(stripe(z+.139,.007),stripe(abs(z+.209)-1.123,.006));
    color*=1.-.58*side*stripe(radius-.387,.022);
    if(y>belt&&y<roof-.068){
      // Pillars, head restraints and rear glass heating elements under
      // a common sky reflection. No black cutouts in the reflection.
      float pillar=side*max(stripe(z+.148,.058),smoothstep(.79,.92,abs(z+.201)));
      float trim=max(stripe(y-belt,.031),stripe(y-roof+.068,.034));
      float seats=1.-smoothstep(.069,.149,length(vec2(x-.389,(y-1.112)*.86)));
      vec3 cabin=mix(vec3(.024,.039,.057),vec3(.004,.008,.014),seats);
      color=cabin*(1.-.74*pillar)+refl*(.265+.46*edge)*(1.-.71*max(pillar,trim));
      if(z<-.68)color+=.007*max(0.,cos(117.*y))*(1.-side);
      color+=vec3(.16,.181,.19)*stripe(y-belt-.005,.012)*side;
    }
    if(y<.261)color*=.29;
  }else if(mode<1.5){
    color+=environment(r)*.066;
  }else if(mode<2.5){
    color=C*1.34;
  }else if(mode<3.5){
    color*=.65+.65*stripe(radius-.286,.014);
  }else{
    float theta=atan(wheel.y,wheel.x)+spin*sign(z);
    float spokes=smoothstep(.0,.32,cos(theta*7.));
    color*=max(.73*stripe(radius-.203,.012),max(.91*stripe(radius,.061),.16+.69*spokes));
  }
  gl_FragColor=vec4(color,1.);
  #include <colorspace_fragment>
}`

// Use one soft footprint in the road plane per instance. Shadow is
// premultiplied, reflected lamp energy adds over the same surface.
const roadVertex=`
varying vec2 q;
varying vec3 W;
void main(){
  q=position.xy*vec2(4.9,15.)+vec2(0.,2.1);
  W=(modelMatrix*instanceMatrix*vec4(q.x,.017,q.y,1.)).xyz;
  gl_Position=projectionMatrix*viewMatrix*vec4(W,1.);
}`
const roadFragment=`
varying vec2 q;
varying vec3 W;
void main(){
  float x=abs(q.x),z=q.y;
  float side=1.-smoothstep(.64,1.47,x);
  float shade=.69*side*(1.-smoothstep(1.58,2.77,abs(z)));
  shade+=.43*(1.-smoothstep(.09,.346,length(vec2(x-.853,abs(z)-1.373))));
  float back=step(z,0.),d=max(0.,abs(z)-1.69);
  float spread=.19+.11*d;
  float ray=(x-.664)/spread;
  float shape=exp(-ray*ray*.77-d*mix(.356,.63,back))*smoothstep(0.,.68,d);
  shape+=.18*exp(-x*x*.42-d*.71)*smoothstep(0.,.72,d);
  float grain=1.+.105*sin(W.z*139.+sin(W.x*76.))+.056*cos(W.x*47.);
  vec3 lamps=mix(vec3(.13,.155,.20),vec3(.286,.048,.022),back);
  gl_FragColor=vec4(lamps*shape*grain,clamp(shade,0.,.94));
}`
const flareVertex=`
varying vec2 q;
varying float face;
varying vec3 lamp;
void main(){
  float end=sign(position.z);
  vec4 world=modelMatrix*instanceMatrix*vec4(sign(position.x)*.665,.714,end*2.30,1.);
  vec3 axis=mat3(modelMatrix*instanceMatrix)*vec3(0.,0.,end);
  face=smoothstep(.015,.75,dot(normalize(cameraPosition-world.xyz),axis));
  vec4 eye=viewMatrix*world;
  q=uv-.5;
  eye.xy+=q*vec2(2.55,1.65)*(end>0.?1.29:1.);
  lamp=end>0.?vec3(.69,.84,1.):vec3(1.,.066,.021);
  gl_Position=projectionMatrix*eye;
}`
const flareFragment=`
varying vec2 q;
varying float face;
varying vec3 lamp;
void main(){
  float power=exp(-length(q)*13.)+.23*exp(-length(q*vec2(1.,7.))*9.);
  gl_FragColor=vec4(lamp,face*power*.98);
}`

export function createVehicles({T,city,vehicles,slope=0,probes}){
  if(probes && (!probes.a?.isCubeTexture || !probes.b?.isCubeTexture ||
       !Number.isFinite(probes.start) || !Number.isFinite(probes.end) || probes.end<=probes.start))
      throw TypeError('Expected two cube maps and a rising Z range')
  const probeInputs=probes?{roadA:{value:probes.a},roadB:{value:probes.b},
    roadRange:{value:new T.Vector2(probes.start,probes.end)}}:{}
  if(!Number.isFinite(slope))throw TypeError('Invalid road slope')
  const groups=new Map(),meshes=[],clockSec={value:0}
  for(const car of vehicles){
    if(![car.x,car.y,car.z,car.yaw,car.l,car.v].every(Number.isFinite)||car.l<=0)
      throw TypeError('Expected a metric vehicle pose and positive length')
    const type=car.taxi?2:car.suv?1:0
    if(!groups.has(type))groups.set(type,[])
    groups.get(type).push(car)
  }
  function add(label,geo,options,list){
    const mat=new T.ShaderMaterial(options)
    const m=new T.InstancedMesh(geo,mat,list.length)
    const matrix=new T.Matrix4()
    m.name='Vehicles / '+label
    m.frustumCulled=false
    list.forEach((car,i)=>{
      matrix.makeRotationY(car.yaw).scale(new T.Vector3(1,1,car.l/4.53))
      matrix.setPosition(car.x,car.y,car.z)
      m.setMatrixAt(i,matrix)
      m.setColorAt(i,new T.Color(car.color??0x88939c))
    })
    city.add(m)
    meshes.push({m,list})
  }
  for(const [type,list] of groups){
    const geo=coach(T,type>0,type===2)
    geo.setAttribute('travel',new T.InstancedBufferAttribute(new Float32Array(list.map(c=>c.v*Math.sign(Math.cos(c.yaw))*Math.hypot(1,slope))),1))
    add(['saloon','crossover','taxi'][type],geo,{
      vertexShader:surfaceVertex,fragmentShader:surfaceFragment,
      defines:{TALL:+(type>0),TAXI:+(type===2),ROAD_PROBES:probes?1:0},uniforms:{clockSec,...probeInputs}
    },list)
  }
  if(vehicles.length){
    const transparent={transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true}
    add('contact and lamp spill',new T.PlaneGeometry(),{
      ...transparent,premultipliedAlpha:true,vertexShader:roadVertex,fragmentShader:roadFragment
    },vehicles)
    const p=[],uv=[],idx=[]
    for(const side of [-1,1])for(const end of [-1,1]){
      const start=p.length/3
      for(const [u,v] of [[0,0],[1,0],[1,1],[0,1]]){
        p.push(side,v,end);uv.push(u,v)
      }
      idx.push(start,start+1,start+2,start,start+2,start+3)
    }
    const halo=new T.BufferGeometry()
    halo.setAttribute('position',new T.Float32BufferAttribute(p,3))
    halo.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
    halo.setIndex(idx)
    add('lamp halos',halo,{...transparent,blending:T.AdditiveBlending,vertexShader:flareVertex,fragmentShader:flareFragment},vehicles)
  }
  function tick(seconds){
    if(!Number.isFinite(seconds))throw TypeError('Expected seconds')
    clockSec.value=seconds
    for(const {m,list} of meshes){
      const attrib=m.instanceMatrix
      for(let i=0;i<list.length;i++){
        attrib.array.set(vehicleCenter(list[i],seconds,slope),16*i+12)
      }
      attrib.needsUpdate=true
    }
  }
  tick.dispose=()=>{
    for(const {m} of meshes){
      city.remove(m);m.material.dispose();m.geometry.dispose();m.dispose()
    }
    meshes.length=0
  }
  return tick
}
