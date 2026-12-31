// Local metric scenes. One instanced draw call, including trunks and branch forks.
// Three dissimilar leaf masses and three side sprays replace a single solid silhouette.
function groveGeometry(T){
 const pos=[],directions=[],mode=[]
 function vertex(p,n,m){pos.push(...p);directions.push(...n);mode.push(m)}
 const sphere=new T.IcosahedronGeometry(1,0),src=sphere.getAttribute('position')
 for(const [j,[x,y,z,u,v,w]] of [
   [.06,1.64,.01,.76,.74,.67],[-.47,1.25,-.18,.72,.52,.56],[.45,1.17,.32,.59,.54,.67]
 ].entries())for(let i=0;i<src.count;i++){
   const a=src.getX(i),b=src.getY(i),c=src.getZ(i)
   vertex([x+u*a,y+v*b,z+w*c],[a,b,c],j+1)
 }
 sphere.dispose()
 function limb(base,tip,r,s,n){
   const at=(p,w,i)=>[p[0]+w*Math.sin(i*2*Math.PI/n),p[1],p[2]+w*Math.cos(i*2*Math.PI/n)]
   for(let i=0;i<n;i++){
     const a=at(base,r,i),b=at(base,r,i+1),c=at(tip,s,i+1),d=at(tip,s,i)
     const normal=[Math.sin((i+.5)*2*Math.PI/n),.08,Math.cos((i+.5)*2*Math.PI/n)]
     for(const p of [a,b,c,a,c,d])vertex(p,normal,0)
   }
 }
 limb([0,-.04,0],[.044,1.44,.018],.057,.024,4)
 limb([.018,.52,0],[-.54,1.28,-.2],.035,.012,3)
 limb([.022,.68,0],[.47,1.24,.34],.032,.013,3)
 for(const [x,y,z] of [[-.28,1.55,.49],[.45,1.51,-.52],[.12,2.03,.2]]){
   // Plant both lower corners inside the crown, including the leeward spray.
   vertex([x-.30,y-.21,z*.48],[-.8,-.2,.2],4)
   vertex([x+.22,y-.18,z*.42],[.7,-.1,.15],4)
   vertex([x+.06,y+.33,z*1.13],[0,1,.2],4)
 }
 const g=new T.BufferGeometry()
 g.setAttribute('position',new T.Float32BufferAttribute(pos,3))
 g.setAttribute('slope',new T.Float32BufferAttribute(directions,3))
 g.setAttribute('part',new T.Float32BufferAttribute(mode,1))
 return g
}
const leafVertex=`
 attribute vec3 slope;
 attribute float part,shadeHeight;
 varying vec3 at, foliage, N, profile;
 varying float organ,direct;
 void main(){
    vec3 seed=instanceMatrix[3].xyz;
    vec3 p=position;
    float key=dot(seed.xz,vec2(.254,.671))+part*3.713;
    if(part>.5&&part<3.5){
      p+=slope*(.104*sin(key+p.z*10.4+p.x*3.4)+.043*cos(key+p.y*23.1));
      p.y+=.167*sin(key+.9);
      p.x+=.113*cos(key+.35);
    }
    at=(instanceMatrix*vec4(p,1.)).xyz;
    foliage=instanceColor;
    // Instance transforms contain orthogonal axes of unequal length.
    mat3 basis=mat3(instanceMatrix);
    vec3 lengths2=vec3(dot(basis[0],basis[0]),dot(basis[1],basis[1]),dot(basis[2],basis[2]));
    N=basis*(slope/lengths2);
    profile=cross(slope,normalize((at-cameraPosition)*basis/lengths2));
    direct=smoothstep(-1.6,1.6,at.y-shadeHeight);
    organ=part;
    gl_Position=projectionMatrix*viewMatrix*vec4(at,1.);
 }`
const leafFragment=`
 varying vec3 at,foliage,N,profile;
 varying float organ,direct;
 uniform vec3 lightDir;
 float fleck(vec3 a){
   vec3 p=fract(a*vec3(.129,.173,.133));
   p+=dot(p,p.yzx+21.8);
   return fract((p.x+p.y)*p.z);
 }
 void main(){
   float footprint=max(.021,length(fwidth(at)));
   vec3 v=normalize(at-cameraPosition);
   float facing=max(0.,dot(v,lightDir));
   vec3 n=normalize(N);
   vec3 c;
   if(organ<.5){
      c=vec3(.051,.033,.019)*(.58+.78*max(0.,dot(n,lightDir))*direct);
      c*=.65+.32*smoothstep(.05,1.1,at.y);
   }else{
      vec3 leaves=at+at.yzx*vec3(.25,-.47,.21);
      float clump=fleck(floor(leaves*vec3(1.95,2.73,2.21)));
      float fine=fleck(floor(leaves*vec3(6.61,12.76,7.23)));
      float fineWeight=1.-smoothstep(.09,.7,footprint);
      float leafNoise=mix(.5,mix(clump,.38*clump+.62*fine,fineWeight),1.-smoothstep(.33,1.34,footprint));
      float edge=1.-abs(dot(n,v));
      // Perforate the silhouette more than the dense centre. Small holes
      // close at distance to keep the foliage stable along a camera path.
      float radial=length(profile);
      float rim=max(smoothstep(.19,.89,edge),smoothstep(.56,.89,radial));
      float hole=organ>3.5?.51+.19*rim:.17+.47*rim;
      // Clip the hard projected corners of each coarse foliage lobe. The
      // projected profile is evaluated in the local, unscaled crown frame.
      if(organ<3.5&&radial>.812+.33*(leafNoise-.5))discard;
      if(leafNoise<hole*(1.-smoothstep(.21,.86,footprint)))discard;
      float tone=1.+.20*sin(at.x*2.03+at.y*.57)*sin(at.z*2.28+at.y*.91);
      n=normalize(n+(leafNoise-.51)*vec3(.39,.58,.31));
      float sun=max(0.,dot(n,lightDir));
      float crown=.55+.45*max(0.,n.y);
      float back=pow(facing,3.)*(.17+.83*rim);
      float thin=clamp(.49+1.8*(foliage.g-.066)+.33*(leafNoise-.5),.22,.78);
      vec3 through=(foliage*vec3(1.65,1.49,.86)+vec3(.08,.12,0.))*vec3(1.,.84,.48);
      c=foliage*crown*tone*(.56+.91*leafNoise);
      c+=direct*crown*(.52+.71*leafNoise)*(vec3(.124,.098,.036)*sun*sun+through*thin*back*.99);
      c*=mix(.73,1.,smoothstep(1.5,5.,at.y));
   }
   // Low canopies sit in the shade of their neighbours. A full sky veil
   // washes out this layer, especially when looking into the sunset.
   c*=mix(.55,.85,smoothstep(0.,13.,at.y));
   vec3 mist=mix(vec3(.060,.106,.157),vec3(.193,.104,.061),pow(facing,8.));
   gl_FragColor=vec4(mix(mist,c,exp(-distance(cameraPosition,at)*.000135)),1.);
   #include <colorspace_fragment>
 }`

// Return the roof shadow height at a tree trunk in local metres. This is a
// short, static solar ray through the same 2 m roof grid as the buildings.
// Sample more densely near the tree, stop at the grid edge, never wrap.
function canopyShadow(heights,sun,x,z){
 if(!heights)return 0
 let blocked=0
 for(let t=2;t<=230;t+=Math.max(2,t*.18)){
   const u=Math.floor((x+t*sun.x)*.5+1024),v=Math.floor((z+t*sun.z)*.5+1024)
   if(u<0||u>=2048||v<0||v>=2048)break
   blocked=Math.max(blocked,heights[v*2048+u]*(640/255)-t*sun.y)
   if(blocked>36)break
 }
 return blocked
}
export function createGrove({T,city,sun},trees,heightMap){
 const mat=new T.ShaderMaterial({uniforms:{lightDir:{value:sun}},side:T.DoubleSide,vertexShader:leafVertex,fragmentShader:leafFragment})
 const mesh=new T.InstancedMesh(groveGeometry(T),mat,trees.length)
 const transform=new T.Matrix4(),scale=new T.Vector3(),color=new T.Color()
 const shadeHeight=new Float32Array(trees.length)
 const n=2048,pixels=new Uint8Array(n*n)
 for(const [i,[x,z,r,t]] of trees.entries()){
   const hue=.5+.5*Math.sin(5*x+1.824*z)
   const form=.5+.5*Math.sin(x*.67-z*.89)
   const y=r*(.76+.23*t+.28*form),spread=1.21-.4*form
   transform.makeRotationY(6.283*t+x*.31).scale(scale.set(r*(.91+.28*hue)*spread,y,r*(.84+.27*t)*spread))
   transform.setPosition(x,0,z)
   mesh.setMatrixAt(i,transform)
   shadeHeight[i]=canopyShadow(heightMap?.image?.data,sun,x,z)
   mesh.setColorAt(i,color.setRGB(.019+.03*hue,.041+.035*t+.021*hue,.015+.022*t))
   // Stamp ambient occlusion and an offset lobe in the direction away from the sun.
   const centerX=n*.5+x*.5,centerZ=n*.5+z*.5
   const radius=Math.max(1.1,r*.78*spread)
   for(let k=0;k<2;k++){
     const xx=centerX-k*sun.x*r*.62,zz=centerZ-k*sun.z*r*.62
     for(let v=Math.max(0,Math.floor(zz-radius));v<=Math.min(n-1,zz+radius);v++){
       for(let u=Math.max(0,Math.floor(xx-radius));u<=Math.min(n-1,xx+radius);u++){
         const coverage=1-((u+.5-xx)**2+(v+.5-zz)**2)/(radius*radius)
         const idx=v*n+u
         if(coverage>0)pixels[idx]=Math.max(pixels[idx],Math.floor(coverage*(k?147:229)))
       }
     }
   }
 }
 mesh.geometry.setAttribute('shadeHeight',new T.InstancedBufferAttribute(shadeHeight,1))
 const field=new T.DataTexture(pixels,n,n,T.RedFormat,T.UnsignedByteType)
 field.minFilter=field.magFilter=T.LinearFilter
 field.needsUpdate=true
 field.name='Tree contact'
 mesh.name='Street and park canopy'
 if(trees.length)city.add(mesh)
 return field
}


// Reflection coordinates come from the same sky, buildings and relief as the main eye.
// Resolve long ripples first. Frequencies shorter than a pixel fade into a rough lobe.
export const tidalWater=`
 uniform mat4 vp;
 uniform sampler2D reflection;
 uniform float clock;
 uniform bool ready;
 float swell(vec2 p){
   vec2 a=floor(p),b=fract(p);
   b=b*b*(3.-2.*b);
   return mix(mix(rnd(a),rnd(a+vec2(1.,0.)),b.x),mix(rnd(a+vec2(0.,1.)),rnd(a+1.),b.x),b.y);
 }
 // A directional slope has a stable phase in world metres. Resolve a crest
 // only when the projected footprint along its own axis fits the wavelength.
 vec2 train(vec2 p,vec2 dir,float period,float slope,vec2 dx,vec2 dy){
   float span=max(abs(dot(dir,dx)),abs(dot(dir,dy)))/period;
   float phase=dot(dir,p)-clock*sqrt(1.56*period);
   return dir*(slope*cos(6.2831853*phase/period)*(1.-smoothstep(.20,.54,span)));
 }
 void main(){
   vec3 v=normalize(cameraPosition-at);
   float d=length(at-cameraPosition);
   vec4 coord=vp*vec4(at,1.);
   vec2 uv=.5+.5*coord.xy/max(.001,coord.w);
   vec2 dx=dFdx(at.xz),dy=dFdy(at.xz);
   float footprint=max(length(dx),length(dy));
   vec2 wind=vec2(.904,.428);
   vec2 side=vec2(-wind.y,wind.x);
   vec2 p=vec2(dot(at.xz,side),dot(at.xz,wind));
   float gust=swell(p*vec2(.017,.044)+clock*vec2(.006,-.023));
   float packet=swell((p+vec2(.29,-.18)*p.yx)*vec2(.079,.119)-clock*.08);
   float group=.41*(smoothstep(.25,.75,packet)-.5);
   vec2 bend=(vec2(gust,packet)-.5)*vec2(4.04,1.40);
   p+=bend;
   float phase=p.y-.73*clock;
   float coarse=swell(vec2(p.x*.063,phase*.247))-.5;
   float slope=swell(vec2(p.x*.225+coarse,phase*.79))-.5;
   float chop=swell(vec2(p.x*.47-phase*.19,phase*1.97+clock*.33))-.5;
   float crossWave=swell(vec2(p.y*.147,p.x*.37+phase*.43+clock*.23))-.5;
   float fine=1.-smoothstep(.13,.51,footprint);
   float mid=1.-smoothstep(.46,1.76,footprint);
   float broad=1.-smoothstep(1.1,5.4,footprint);
   float exposed=mix(.63,1.,meta.x)*(.67+.66*smoothstep(.18,.82,gust));
   vec2 wave=wind*(coarse*broad*.59+slope*mid*.67*(1.+group)+chop*fine*.51*(1.-group))
            +side*(crossWave*mid*.51+slope*.17*mid);
   vec2 q=at.xz+side*bend.x+wind*bend.y;
   vec2 tilt=train(q,vec2(.559,-.829),6.70,.0086,dx,dy)
            +train(q,vec2(.326,.946),3.63,.0090,dx,dy)
            +train(q,vec2(.017,-1.),1.49,.0088,dx,dy)
            +train(q,vec2(.966,.259),4.27,.0063,dx,dy)
            +train(q,vec2(.799,-.602),2.89,.0049,dx,dy);
   wave=(wave+tilt*9.)*exposed;
   vec3 N=normalize(vec3(.124*wave.x,1.,.124*wave.y));
   vec3 R=reflect(-v,N);
   float farBlend=smoothstep(950.,6800.,d);
   float grazing=pow(1.-clamp(v.y,0.,1.),4.);
   vec2 jitter=vec2(.011*dot(wave,vec2(v.z,-v.x)),.074*dot(wave,v.xz));
   // Gradually remove distortion before the mirror's border instead of stretching its pixels.
   vec2 edge=min(uv,1.-uv);
   float pad=smoothstep(.0,.038,min(edge.x,edge.y));
   vec2 sampleUV=clamp(uv+jitter*pad*(1.-.81*farBlend),.001,.999);
   float alignment=clamp(dot(-v,lightDir),.0,1.);
   vec3 haze=mix(vec3(.20,.303,.406),vec3(.87,.443,.189),pow(alignment,8.));
   // Unresolved wave trains broaden the return. Derivatives of the flat
   // reflection keep one sharp crest from smearing an adjacent tower.
   float solar=smoothstep(.906,.974,alignment);
   float rough=.84+.57*exposed+1.52*(1.-mid)+1.68*solar;
   vec2 mx=dFdx(uv)*rough,my=dFdy(uv)*rough;
   vec3 reflected=ready?textureGrad(reflection,sampleUV,mx,my).rgb:haze;
   float amount=mix(.27,.91,grazing);
   vec3 body=mix(vec3(.013,.034,.046),vec3(.026,.059,.073),gust);
   vec3 col=mix(body,reflected*vec3(.76,.85,.909),amount);
   float glint=clamp(dot(R,lightDir),.0,1.);
   float sharpness=mix(312.,1452.,mid)/(1.+1.12*solar*exposed);
   float sparkle=pow(glint,sharpness)*(.81*sharpness/1452.)+pow(glint,140.)*.067;
   col+=vec3(1.,.635,.306)*sparkle*smoothstep(.058,.47,reflected.r)*(.39+mid*.73);
   // Vary the light returned by resolved crossing facets, not just the UVs.
   // Unresolved waves lose contrast gradually as their footprints grow.
   float ripple=swell(vec2(p.x*.58+coarse*.7,phase*2.92+slope*.82+clock*.91))-.5;
   // A narrow footprint across a long crest can still resolve horizontal
   // variation even where the footprint along the sight line spans metres.
   float streaks=1.-smoothstep(.54,2.84,max(abs(dot(dx,side)),abs(dot(dy,side))));
   float band=.31*coarse*broad+.41*slope*mid+.38*chop*fine+.28*ripple*fine+tilt.y*5.;
   band+=.21*streaks*(1.-mid)*crossWave;
   // Limit stripe contrast at grazing angles and preserve cross-wind
   // detail by moving some of the variation across the long crests.
   float distanceWeight=smoothstep(.40,.94,grazing);
   float transverse=(swell(p*vec2(1.5,.41)+bend+clock*vec2(-.15,.43))-.5);
   float contrast=clamp(band*exposed*(1.-.45*distanceWeight)+.12*transverse*streaks,-.42,.57);
   col*=1.+.083*dot(wave,wind)+(ready?contrast:0.);
   col+=vec3(.043,.058,.078)*max(0.,contrast)*grazing*float(ready);
   col=mix(col,haze,.42*farBlend+.25*smoothstep(4800.,13500.,d));
`
