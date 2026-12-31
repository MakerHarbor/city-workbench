// Directional parallax inside grouped office and retail bays. Intersect
// in the local facade frame so side walls, partitions and ceiling panels
// visibly move with the lens. The "interior" is a procedural volume.
export const facadeVertex=`
 attribute vec4 bay,detail;
 attribute vec3 facade;
 varying vec3 at;
 varying vec4 pane;
 flat varying vec4 profile;
 flat varying vec3 mode;
 void main(){
   at=position; pane=bay; profile=detail; mode=facade;
   gl_Position=projectionMatrix*viewMatrix*vec4(at,1.);
 }`
export const facadeFragment=`
 varying vec3 at;
 varying vec4 pane;
 flat varying vec4 profile;
 flat varying vec3 mode;
 uniform float front, process, haze;
 uniform vec3 sunAxis,skyMist,lightMist;
 uniform sampler2D districtH;
 uniform samplerCube lowEnv, highEnv;
 uniform bool hasEnv;
 float rnd(vec2 p){
  vec3 z=fract(vec3(p.xyx)*vec3(.117,.199,.153));
  z+=dot(z,z.zyx+17.05);return fract((z.x+z.y)*z.z);
 }
 float line(float t,float w,float a){
  a=max(a,.002);
  float d=abs(fract(t+.5)-.5);
  return mix(1.-smoothstep(w-a*.5,w+a*.5,d),2.*w,smoothstep(.19,.96,a));
 }
 float skyCover(vec3 origin,vec2 dir,int samples) {
  float stepLength=exp(5.6/max(1.,float(samples)));
  float d=3.6,sky=-2.;
  for(int i=0;i<32;i++){
   if(i>=samples)break;
   vec2 uv=(origin.xz+dir*d)/4096.+.5;
   float h=texture2D(districtH,uv).r*640.;
   h*=1.-smoothstep(.49,.5,max(abs(uv.x-.5),abs(uv.y-.5)));
   sky=max(sky,(h-origin.y-.75)/d);
   d*=stepLength;
  }
  return sky;
 }
 vec3 interior(vec3 look,vec2 o,float tick,float s,float mall,float lit,vec3 tint,float softness){
  vec3 cell=vec3(o,.0);
  vec3 D=vec3(look.xy,look.z*.83);
  vec3 span=abs(step(vec3(0.),D)-cell)/max(abs(D),vec3(.0001));
  float t=min(min(span.x,span.y),span.z);
  vec3 q=clamp(cell+D*t,0.,1.);
  float ceiling=step(span.y,min(span.x,span.z))*step(0.,look.y);
  float side=step(span.x,min(span.y,span.z));
  float back=1.-max(ceiling,side);
  float edge=smoothstep(0.,.09,min(min(q.x,1.-q.x),min(q.z,1.-q.z)));
  float fixture=(1.-smoothstep(.06,.09,abs(fract(q.z*3.)-.5)))*smoothstep(.10,.19,q.x)*(1.-smoothstep(.81,.90,q.x));
  float column=1.-smoothstep(.018,.033,abs(fract(q.x*3.+s*.3)-.5));
  float aisle=step(.27,fract(q.x*1.3+s))*smoothstep(.27,.42,q.y);
  float frame=1.-smoothstep(.06,.09,abs(fract(q.z*2.)-.5));
  float depth=.27+.42*edge;
  float lum=ceiling*(.44+.11*depth+1.58*fixture)+side*(.35-.20*frame)+back*(.26+.33*aisle-.17*column);
  float blind=smoothstep(.015,.045,o.y-.93+.62*step(.58,tick)*s);
  lum=mix(lum,.13+.08*step(.5,fract(o.y*16.)),blind);
  lum=mix(lum,.44,softness);
  return tint*lit*(lum+.17*mall);
 }
 void main(){
  float H=profile.x,levels=profile.y,seed=profile.z,role=mode.x,style=mode.y;
  int count=int(profile.w+.5);
  float y=at.y-mode.z;
  float top=clamp(y/H,0.,1.);
  vec3 V=normalize(cameraPosition-at),N=normalize(cross(dFdx(at),dFdy(at)));
  vec3 S=sunAxis,R=reflect(-V,N);
  float dist=distance(cameraPosition,at);
  float graze=pow(clamp(1.-dot(N,V),0.,1.),3.);
  float eps=max(.003,fwidth(at.y));
  vec2 da=max(fwidth(at.xz),vec2(.003));
  float depth=.48+.52*smoothstep(.0,21.,y);
  vec3 warm=vec3(1.,.53,.23),cool=vec3(.37,.69,.83);
  float spec=pow(max(dot(R,S),0.),46.);
  float diffuse=clamp(dot(N,S),0.,1.);
  vec3 color=vec3(0.);
  if(role<.5){
   float expo=1.-step(.5,abs(style-2.));
   float retail=1.-step(.5,abs(style-1.));
   float masonry=1.-step(.5,abs(style-3.));
   float steel=1.-step(.5,abs(style-6.));
   float office=1.-step(.5,abs(style-4.));
   float curved=1.-step(.5,abs(style-5.));
   float hotel=1.-step(.5,abs(style-7.));
   float balcony=1.-step(.5,abs(style-11.));
   int shadow=count/3;
   float slope=skyCover(at+N*2.4, S.xz,shadow);
   float shade=1.-smoothstep(-.055,.117,slope-S.y/max(.05,length(S.xz)));
   float sun=diffuse*shade;
   float AO=depth*(1.-.35*smoothstep(.24,1.51,slope));
   float w=max(.85,pane.y);
   float pitch=1.52+retail*.77+expo*1.42+masonry*1.33+office*.10+hotel*1.14+balcony*1.59;
   float bays=max(1.,floor(w/pitch+.5)),bay=pane.x*bays/w;
   float row=y*levels/H;

   float ax=max(.001,fwidth(bay)),ay=max(.001,fwidth(row));
   float soft=smoothstep(.24,1.05,max(.46*ax,ay));
   vec2 xy=floor(vec2(bay,row));
   float floorKey=rnd(vec2(xy.y,seed*47.));
   float sideKey=rnd(floor(pane.zw*9.)+seed*37.);
   float roomKey=rnd(vec2(floor(bay/3.),xy.y)+vec2(5.9*sideKey,seed*37.));
   float paneKey=rnd(xy+sideKey*11.);
   float bent=(paneKey-.5)*(1.-soft);
   float occupancy=smoothstep(.57,.76,roomKey*.57+floorKey*.43);
   occupancy=max(occupancy,retail*(.35+.34*roomKey));
   occupancy=max(occupancy,expo*.24+hotel*.035);
   occupancy=max(occupancy,.50*(1.-smoothstep(3.,8.,y)));
   float repeated=max(masonry,max(balcony,hotel));
   occupancy=mix(occupancy,step(.69,paneKey)*(.38+.63*roomKey),repeated);
   occupancy=mix(occupancy,.071+.165*floorKey,.83*smoothstep(.31,.97,max(ay,ax*.4)));
   occupancy=mix(occupancy,.135+.083*seed,smoothstep(.88,1.9,ay));
   float mullion=line(bay,.033+.143*masonry+.08*hotel+.074*balcony,ax);
   float seam=line(row,.054+.036*office+.045*expo+.15*masonry+.066*hotel+.111*balcony,ay);
   float module=line(bay/3.,.016+.008*steel,ax/3.);
   float slab=line(row-.13,.061,ay);
   float separation=line((row+2.)/13.,.039,ay/13.)*step(121.,H);
   float ribs=line((row+.55)*10.,.16,ay*10.);
   float riser=max(mullion,max(module,seam));
   vec3 q=normalize(R+vec3(.009,.038,.007)*bent);
   float obs=skyCover(at+N*1.95,normalize(q.xz+vec2(.001)),count-shadow);
   float sky=smoothstep(-.066,.066,q.y/max(.015,length(q.xz))-obs);
   float horizon=exp(-abs(q.y)*3.91);
   vec3 refl=mix(vec3(.061,.132,.248),vec3(.54,.29,.235),horizon);
   if(hasEnv){
    vec3 raw=mix(textureCube(lowEnv,q,1.4).rgb,textureCube(highEnv,q,1.15).rgb,smoothstep(68.,350.,at.y));
    refl=mix(refl,min(raw,vec3(1.6)),.81);
   }
   vec3 night=vec3(.013,.028,.05)*(.82+.39*top)+warm*(.02+spec*.106)*horizon;
   refl=mix(night,refl,sky*.79+.21);
   vec3 hue=mix(vec3(.57,.82,1.),vec3(1.,.90,.84),seed);
   if(style==10.)hue=vec3(.53,.93,1.1);
   if(style==8.)hue=vec3(.45,.88,1.31);
   if(style==9.)hue=vec3(.39,.62,.66);
   if(style==4.)hue=vec3(.88,.94,.97);
   if(style==5.)hue=vec3(.38,.78,1.03);
   if(style==1.)hue=vec3(1.04,.82,.65);
   vec3 glass=hue*refl*(.46+.45*graze+.21*bent+.14*curved+.08*steel);
   glass+=vec3(.012,.020,.029)*(.48+.37*top+.39*bent)+warm*spec*.31;
   vec3 light=mix(vec3(1.14,.60,.29),vec3(.78,.88,1.02),smoothstep(.25,.95,floorKey*.64+seed*.36));
   light=mix(light,vec3(1.21,.68,.32),max(hotel,max(retail,expo)));
   vec3 look=vec3(-dot(V.xz,pane.zw),-V.y,max(.01,dot(V,N)));
   vec3 room=light*occupancy*(.46+.12*retail);
   if(count>1&&soft<.99)room=interior(look,fract(vec2(bay/3.,row)),paneKey,roomKey,retail,occupancy,light,soft);
   float fres=clamp(.85-.46*graze,0.,1.);
   vec3 windows=glass*AO+room*(1.-.7*slab)*fres;
   vec3 metal=mix(vec3(.068,.102,.158),vec3(.26,.23,.19),seed*.82+retail*.18);
   metal=mix(metal,mix(vec3(.27,.182,.135),vec3(.35,.33,.30),seed),masonry);
   metal+=vec3(.094,.092,.083)*balcony+vec3(.054,.043,.028)*hotel;
   metal*=.36+.38*top+.34*graze;
   metal+=warm*(sun*.28+spec*.41)+cool*.084*graze;
   color=mix(windows,metal,clamp(riser,0.,1.));
   color=mix(color,(.18+.61*ribs)*metal,separation);
   color+=warm*line(row-.89,.016,ay)*retail*.28;
   color+=steel*module*vec3(.15,.20,.22);

   if(expo>.5)color+=warm*(.075+.16*line(row-.91,.026,ay));
   float endCourse=exp(-abs(y-H+2.)*.84);
   float sparse=step(70.,H)*step(.51,seed);
   color+=mix(warm,cool,step(.47,seed))*.26*endCourse*sparse;
   float edge=1.-smoothstep(.01,.6+ax,min(pane.x,w-pane.x));
   color+=mix(warm,cool,step(.65,seed))*edge*.17*step(.78,seed)*step(86.,H);
  }else if(role<1.5){
   float lines=line(at.x*.36,.024,da.x*.36)+line(at.z*.23,.031,da.y*.23);
   float panel=rnd(floor(at.xz*vec2(.149,.163)));
   color=(vec3(.045,.068,.082)+vec3(.069,.064,.048)*seed)*(.77+.30*panel+.13*lines);
   color+=diffuse*warm*.155;
   if(style==2.)color+=vec3(.074,.06,.049);
  }else if(role<2.5){
   color=vec3(.099,.139,.18)*(.33+.54*top+.21*graze+.15*N.y);
   color+=warm*(.38*diffuse+.77*spec);
   if(style==6.)color+=vec3(.107,.147,.185)*(.67+.47*graze);
   if(style==2.)color+=vec3(.157,.151,.134);
  }else if(role<3.5)color=vec3(.027,.048,.076)*depth+warm*.21*diffuse;
  else if(role<4.5)color=mix(warm,cool,step(.76,seed))*1.32;
  else if(role<5.5){
   float joint=line(at.y*.85,.022,eps*.85);
   color=vec3(.179,.152,.134)*(.53+.43*top+.71*diffuse-.26*joint);
  }else if(role<6.5)color=vec3(.047,.063,.084)*(.38+.93*line(at.y*2.2,.18,2.2*eps));
  else if(role<7.5)color=vec3(.022,.056,.032)*(.63+.41*N.y)+warm*.062*diffuse;
  else if(role<8.5)color=vec3(.025,.029,.041);
  else color=(vec3(.147,.199,.234)+warm*(.35*diffuse+.52*spec))*(.65+.30*top);
  float towards=pow(max(dot(-V,S),0.),7.);
  vec3 mist=mix(skyMist,lightMist,towards);
  color=mix(mist,color,exp(-dist*haze));
  vec3 farTint=mix(vec3(.136,.196,.29),vec3(.56,.305,.186),towards);
  color=mix(color,farTint,.63*smoothstep(3100.,8200.,dist));
  if(process>.5){
   float x=at.x*.71+at.z*.32+at.y*.12+front;
   float diff=max(0.,dot(N,normalize(vec3(-.81,.63,-.3))));
   color=mix(color,vec3(.54,.61,.65)*(.22+.54*diff+.13*top),smoothstep(2.,12.,x));
   color+=vec3(.105,1.,.921)*(exp(-abs(x)*.49)*1.36+exp(-abs(x)*.049)*.22);
  }
  gl_FragColor=vec4(max(vec3(.0001),color),1.);
  #include <colorspace_fragment>
 }`
