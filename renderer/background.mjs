// Opt-in facade treatment. Inferences affect only shading. Layout uses the
// existing wall lengths, floor counts, material tags and stable building seed.
import {facadeFragment} from './district-facade.mjs'

export const families=['glazed','fins','ribbon','frame','loggia','balcony','punched','hall','shop']
// Estimated surface responses adapted from the waterfront material study.
// Keep reflected light independent of the opaque panels. The fourth channel
// of the existing normalized byte attribute holds a mixed-radix index.
export const coatings=[
 // name, tint in linear light, roughness
 ['slate',.208,.224,.272,.103],['pearl',.45,.358,.217,.184],
 ['smoke',.214,.190,.161,.225],['celadon',.217,.325,.248,.075],
 ['silver',.526,.508,.501,.094],['tungsten',.274,.216,.173,.153],
 ['champagne',.51,.302,.131,.122],['blue steel',.159,.195,.205,.106]]
export const panels=[
 // name, sRGB, approximate sheen class from matte to satin to metal
 ['precast',[183,173,158],0],['sandstone',[180,157,124],0],
 ['aluminium',[200,195,184],2],['anodised',[98,95,91],2],
 ['zinc',[124,121,112],1],['porcelain',[205,197,181],0],
 ['champagne',[186,162,129],2],['pewter',[146,139,127],1],
 ['limestone',[197,177,153],0],['bronze',[152,130,106],1],
 ['enamel',[218,212,201],1]]
// Choices stay coherent within each facade family. Explicit material and
// colour tags take precedence over inferred finishes.
const finishes=[
 [[3,2],[4,10],[7,7],[0,3]], [[0,2],[6,9],[4,7],[3,4]],
 [[7,8],[5,4],[0,7],[2,3]], [[4,9],[1,6],[7,0],[5,7]],
 [[2,0],[5,8],[1,1],[7,5]], [[5,0],[2,1],[1,10],[7,8]],
 [[2,1],[5,8],[0,0],[2,5]], [[0,4],[2,2],[7,0],[4,7]],
 [[6,8],[1,6],[5,9],[4,2]]]
const named=new Map(Object.entries({white:'eeeeea',silver:'b9c1c7',blue:'417da4',cyan:'6ab3b4',gray:'92979b',grey:'92979b',gold:'bf9c63',black:'333843',darkgrey:'51575b',darkgray:'51575b'}))
export function facadePlan(tags,style,seed){
 const mat=tags['building:material'],use=tags.building
 const home=['apartments','residential','house','dormitory'].includes(use)
 const stone=['concrete','brick','stone','plaster','marble'].includes(mat)
 const glass=mat==='glass'||mat==='mirror'
 // Mix whole facade systems, never independently switch styles per pane.
 const code=Math.floor(seed*65521)%12
 const kind=style===1?8:style===2?7:
   home?(code<5?4:code<9?5:6):
   mat==='mirror'?0:mat==='metal'?1:glass?(code<6?0:code<10?1:2):
   style===7?3:stone?(code<5?6:3):style===3?6:
   code<3?0:code<7?1:code<10?2:3
 const raw=String(tags['building:colour']||'').trim().toLowerCase()
 const hex=named.get(raw)??(/^#[0-9a-f]{6}$/.test(raw)?raw.slice(1):null)
 const variant=Math.floor(seed*13613)%4
 let [coat,panel]=finishes[kind][variant]
 if(mat==='mirror'){coat=variant%2?4:3;panel=variant%2?10:2}
 else if(stone){coat=2;panel=mat==='brick'?1:mat==='marble'?5:mat==='stone'?8:0}
 else if(mat==='metal')panel=variant%2?2:4
 const rgb=hex?[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)):panels[panel][1]
 const packed=kind+families.length*(coat+coatings.length*panels[panel][2])
 return {kind,rgb,tagged:!!hex,coat,panel,packed}
}
export const backgroundVertex=`
 attribute vec4 bay,detail,cladding;
 attribute vec3 facade;
 varying vec3 at;
 varying vec4 pane;
 flat varying vec4 profile,finish,coating;
 flat varying vec3 mode;
 void main(){
   at=position; pane=bay; profile=detail; mode=facade; finish=cladding;
   float code=floor(255.*cladding.a+.5);
   finish.a=mod(code,9.);
   code=floor(code/9.);
   int k=int(mod(code,8.));
   // Resolve the coating at vertices. Avoid a palette texture or any
   // additional lookups in the fragment shader.
   const vec4 table[8]=vec4[8](${coatings.map(([,r,g,b,a])=>'vec4('+[r,g,b,a].join(',')+')').join(',')});
   coating=table[k];
   mode.y=floor(code/8.);
   gl_Position=projectionMatrix*viewMatrix*vec4(at,1.);
 }`

// Share the existing anti-aliased line, height probe and room intersection
// functions. A failed shader boundary check should break the build explicitly.
const main=facadeFragment.indexOf('void main()')
const sweep=facadeFragment.lastIndexOf('if(process>.5)')
if(main<0||sweep<=main)throw Error('Check shared district GLSL functions')
export const backgroundFragment=facadeFragment.slice(0,main)+`
 flat varying vec4 finish,coating;
 float eq(float a,float b){return 1.-step(.5,abs(a-b));}
 void main(){
   float role=mode.x,H=profile.x,seed=profile.z;
   int count=int(profile.w+.5);
   float y=at.y-mode.z,top=clamp(y/H,0.,1.);
   vec3 V=normalize(cameraPosition-at);
   vec3 N=normalize(cross(dFdx(at),dFdy(at)));
   vec3 S=sunAxis;
   vec3 R=reflect(-V,N);
   float dist=distance(at,cameraPosition);
   float grazing=pow(clamp(1.-dot(N,V),0.,1.),4.);
   float spec=pow(clamp(dot(R,S),0.,1.),64.);
   float facing=max(dot(N,S),0.);
   float arch=finish.a,metal=mode.y*.5;
   float fin=eq(arch,1.),strip=eq(arch,2.),grid=eq(arch,3.);
   float insetBay=eq(arch,4.),deck=eq(arch,5.),stone=eq(arch,6.);
   float home=insetBay+deck,hall=eq(arch,7.),mall=eq(arch,8.);
   float mineral=home+stone;
   vec3 tone=finish.rgb;
   vec3 tint=mix(sqrt(coating.rgb),tone,.17);
   vec3 warm=vec3(1.,.56,.25);
   float age=fract(seed*31.719);
   float upper=smoothstep(.03,.96,top);
   float ground=.58+.42*smoothstep(0.,19.,y);
   float shutter=smoothstep(1250.,4600.,dist);
   float cadence=fract(seed*73.239);
   float row=y*profile.y/H;
   float ay=max(.001,fwidth(row));
   float w=max(.3,pane.y);
   float pitch=1.30+.42*cadence+.34*grid+home*1.34+1.53*stone+2.3*hall+.73*mall;
   float n=max(1.,floor(w/pitch+.5)),bay=pane.x*n/w;
   float ax=max(.001,fwidth(bay));
   float fade=smoothstep(.20,1.02,max(.44*ax,ay));
   float visible=1.-smoothstep(.26,1.35,max(ax,ay));
   float gridX=2.+floor(3.*age);
   float gridY=2.+floor(cadence*2.95);
   float slab=line(row,.067+.066*strip+.033*home+.106*stone,ay);
   float frame=line(bay,.027+.034*fin+.069*home+.121*stone,ax);
   float spine=line(bay/gridX,.019+.023*fin+.039*insetBay,ax/gridX);
   float beam=line(row/gridY,.036,ay/gridY);
   float groove=line(row*5.,.125,ay*5.);
   float gap=min(pane.x,w-pane.x);
   float edgeWidth=max(.02,ax*w/n);
   float corner=1.-smoothstep(.11,.34+edgeWidth,gap);
   float serviceCycle=10.+floor(10.*cadence);
   float service=line((row+floor(3.*age))/serviceCycle,.50/serviceCycle,ay/serviceCycle)*step(72.,H);
   float capDepth=min(H*.17,1.6+4.8*age);
   float crown=smoothstep(-.5,.5,H*top-H+capDepth)*step(36.,H);
   float baseEntry=1.-smoothstep(4.,6.+3.*mall,y);
   vec3 color;
   if(role<.5){
     int shadow=count/3;
     float occ=skyCover(at+N*2.35,S.xz,shadow);
     float sun=facing*(1.-smoothstep(-.048,.12,occ-S.y/max(.05,length(S.xz))));
     float occl=ground*(1.-.36*smoothstep(.16,1.55,occ));
     float floorKey=rnd(vec2(floor(row),seed*83.));
     float faceKey=rnd(floor(pane.zw*9.)+seed*29.);
     float tenant=rnd(vec2(floor(row/gridY),seed*57.));
     float suite=floor(bay/(gridX+1.));
     float roomKey=rnd(vec2(suite+faceKey*13.,floor(row)+seed*79.));
     float localKey=rnd(vec2(floor(bay)+faceKey*11.,floor(row)+seed*19.));
     float glassWave=(sin(at.y*.048+seed*33.)+.55*sin(bay*.31+seed*15.));
     float glassBend=(localKey-.5)*visible;
     // Correlate nearby suites, backing, blind height and reflection blur.
     // Preserve broad variation when the individual panes become subpixel.
     float readable=1.-smoothstep(.25,1.12,max(ax/(gridX+1.),ay));
     float backing=((roomKey-.5)*.58+(floorKey-.5)*.28)*readable
                  +.24*(tenant-.5)*(1.-fade)+.064*glassBend;
     float blind=.22*(1.-smoothstep(.16,.27,roomKey))*readable;
     vec2 bow=(fract(vec2(bay,row))-.5)*(.018+.016*localKey)*visible;
     vec3 tilt=vec3(pane.z*bow.x,.009*glassWave+.015*glassBend+bow.y,pane.w*bow.x);
     vec3 q=normalize(R+tilt);
     vec2 dir=q.xz/max(.001,length(q.xz));
     float horizon=skyCover(at+N*1.95,dir,count-shadow);
     float openSky=smoothstep(-.08,.08,q.y/max(.015,length(q.xz))-horizon);
     float facingSky=smoothstep(-.25,.48,q.y);
     vec3 sheen=mix(vec3(.024,.054,.095),vec3(.16,.29,.47),facingSky);
     if(hasEnv){
       float bias=.46+4.5*coating.a+.61*mineral+.75*shutter-.34*backing+blind;
       vec3 env=mix(textureCube(lowEnv,q,bias).rgb,textureCube(highEnv,q,bias).rgb,smoothstep(30.,276.,at.y));
       sheen=mix(sheen,min(env,vec3(1.48)),.77-.24*mineral);
     }
     // Continuous sky and street reflections go across window boundaries.
     vec3 glass=mix(vec3(.012,.029,.054),sheen,.28+.72*openSky);
     glass*=mix(tint,vec3(.89,.94,.99),grazing)*(.74+.37*grazing+.27*upper+.12*age-.16*mineral);
     glass+=vec3(.005,.012,.024)+warm*spec*.29;
     glass*=1.+backing*(.86-.55*grazing);
     glass+=vec3(.27,.25,.22)*blind*(1.-grazing);
     vec3 stoneColor=pow(tone,vec3(2.2));
     vec3 panel=stoneColor*(.16+.20*upper+.32*sun+.13*grazing)*mix(vec3(.79,.88,1.08),vec3(1.25,1.03,.84),sun);
     panel+=vec3(.009,.012,.015)+metal*(.14*warm*spec+.11*sheen*grazing);
     // Shared suites and mechanical floors break up all-over stippling.
     float occupancy=smoothstep(.57,.80,.47*roomKey+.34*floorKey+.19*tenant+.14*(age-.54));
     float apartment=step(.81,roomKey)*(.23+.67*floorKey);
     occupancy=mix(occupancy,apartment,mineral);
     occupancy=mix(occupancy,.06+.115*tenant,fade);
     occupancy=mix(occupancy,.073+.05*age,shutter);
     occupancy=max(occupancy,baseEntry*(.17+.19*mall));
     occupancy*=(1.-.91*service)*(1.-.84*crown)*(.86-.38*hall);
     vec3 light=mix(vec3(1.12,.57,.23),vec3(.61,.79,.95),smoothstep(.24,.84,floorKey*.54+seed*.46));
     light=mix(light,vec3(1.06,.57,.24),.73*mineral);
     vec3 room=light*occupancy*.42;
     if(count>1&&fade<.99)room=interior(vec3(-dot(V.xz,pane.zw),-V.y,max(.01,dot(V,N))),
       fract(vec2(bay/(gridX+1.),row)),localKey,roomKey,mall,occupancy,light,fade);
     float shade=1.-(.11+.27*home)*line(row+.27,.19,ay);
     vec3 windows=(glass*occl+room*(.88-.45*grazing))*shade;
     float opaque=max(slab,frame);
     opaque=max(opaque,spine*(.12+.84*fin+.76*grid+.88*insetBay));
     opaque=max(opaque,beam*grid);
     opaque=max(opaque,hall*(.51+.18*groove));
     vec3 trim=mix(panel*.66,panel*1.24,fin+grid+home);
     color=mix(windows,trim,opaque*(1.-.34*baseEntry));
     color=mix(color,panel*(.74+.16*groove),service*.89);
     color=mix(color,glass*.72+panel*.37,crown*(1.-.75*spine));
     float balcony=line(row-.18,.103,ay)*deck;
     color=mix(color,glass*.65+panel*.39,balcony);
     color+=panel*(corner*(.19+.42*grid)*visible+fin*spine*.22);
     color+=warm*(.066+.046*age)*line(row-.91,.023,ay)*baseEntry;
     color+=mix(vec3(.31,.52,.73),warm,age)*crown*line(row,.043,ay)*.27*step(.70,cadence);
     color*=mix(.94,1.07,faceKey)*(.89+.11*upper);
   }else{
     // Keep the supplied geometry and rooftop plant within its existing cap.
     vec3 finishColor=pow(tone,vec3(2.2))*(.20+.33*facing+.19*upper);
     color=finishColor+vec3(.008,.013,.018);
     if(role<1.5)color=mix(vec3(.036,.049,.06),color,.29)+warm*.076*facing;
     else if(role<2.5)color+=vec3(.02,.03,.043)+warm*(.16*facing+.30*spec);
     else if(role<3.5)color*=.45;
     else if(role<4.5)color=mix(warm,vec3(.53,.74,1.),age)*.83;
     else if(role<6.5)color*=.63+.12*groove;
     else if(role<8.5)color*=.36;
     else color=mix(color,vec3(.044,.099,.16),.51);
   }
   float towards=pow(max(dot(-V,S),0.),7.);
   vec3 mist=mix(skyMist*vec3(.78,.93,1.09),lightMist,towards);
   float opticalDepth=dist*haze*(.79+.30*shutter+.09*(1.-upper));
   color=mix(mist,color,exp(-opticalDepth));
   color=mix(color,mix(vec3(.126,.175,.251),vec3(.415,.27,.19),towards),.58*smoothstep(3300.,8700.,dist));
 `+facadeFragment.slice(sweep)
