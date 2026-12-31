// WebGL 2 detail pass for the metric district facade shader. Reuses the two
// district probes, window coordinates and height field already in the shader.
// No screen-space or time-based random seeds, including during still capture.
const patches = [
 ['vec3 q=normalize(R+vec3(.009,.038,.007)*bent);', `
   // cwPane: deflection varies across a sealed unit. Derivatives always
   // come from the continuous coordinates before the per-pane floor.
   vec2 cwPane=fract(vec2(bay,row));
   vec2 cwUV=cwPane*2.-1.;
   float cwFine=1.-smoothstep(.056,.41,max(ax,ay));
   vec2 cwCurve=cwUV*(1.-cwUV.yx*cwUV.yx);
   vec2 cwTilt=cwFine*(cwCurve*(.004+.010*roomKey)+
      vec2(paneKey-.5,floorKey-.5)*vec2(.013,.008));
   vec3 q=normalize(R+vec3(pane.z*cwTilt.x,cwTilt.y,pane.w*cwTilt.x));
 `],
 ['vec3 raw=mix(textureCube(lowEnv,q,1.4).rgb,textureCube(highEnv,q,1.15).rgb,smoothstep(68.,350.,at.y));', `
    // Explicit mip selection prevents a pane boundary changing the blur of
    // both pixels in a derivative pair. Grazing views still need filtering.
    float cwMip=clamp(.35+.58*paneKey*cwFine+log2(1.+9.*ax+12.*ay),.4,5.);
    vec3 raw=mix(textureLod(lowEnv,q,cwMip).rgb,textureLod(highEnv,q,cwMip).rgb,smoothstep(68.,350.,at.y));
 `],
 ['refl=mix(night,refl,sky*.79+.21);',`
   // The part of the probe below the horizon also contains city lights.
   refl=mix(night,refl,mix(.55,.96,sky));
 `],
 ['vec3 windows=glass*AO+room*(1.-.7*slab)*fres;',`
   // Layer a spandrel, a recessed blind and a partition at three depths.
   float cwAngle=clamp(look.x/max(.15,look.z),-4.,4.);
   float cwPartition=line((bay+.41*cwAngle)/3.-.014,.009,ax/3.);
   float cwBlindTop=.97-.54*smoothstep(.48,.89,roomKey)*(.65+.35*paneKey);
   float cwBlind=smoothstep(cwBlindTop-ay-.008,cwBlindTop+ay+.008,cwPane.y+.025*look.y);
   float cwSlats=line(row*38.,.185,ay*38.);
   float cwApron=line(row-.019,.124,ay);
   float cwHead=line(row+.168,.011,ay);
   float cwGlassWeight=1.-smoothstep(.12,.66,max(ax,ay));
   room*=mix(1.,(.93-.48*cwPartition)*(1.-cwBlind*(.38+.36*cwSlats)),cwGlassWeight);
   room+=light*occupancy*cwHead*.13*cwGlassWeight;
   room*=1.-.87*cwApron;
   float cwFloor=mix(1.,.92+.14*floorKey+.05*paneKey,cwGlassWeight);
   vec3 cwSky=glass*mix(vec3(1.),vec3(.76,1.02,1.21),steel)*cwFloor;
   vec3 windows=cwSky*AO*(1.-.33*cwApron)+room*(1.-.7*slab)*fres;
   windows+=vec3(.012,.019,.032)*cwApron;
   windows+=cwFine*cwBlind*vec3(.018,.022,.026)*(.7+.3*cwSlats);
 `],
 ['color=mix(windows,metal,clamp(riser,0.,1.));',`
   // The thin offset highlights model the bevels of a recessed gasket.
   float cwSeal=max(line(bay,.040,ax),line(row,.034,ay));
   float cwEdge=max(line(bay-.029,.0046,ax),line(row+.028,.0024,ay));
   float cwShadow=max(line(bay+.046,.013,ax),line(row-.039,.009,ay));
   float cwMask=cwFine*steel;
   windows*=1.-cwFine*(.29*cwShadow+.36*cwSeal);
   riser=mix(riser,max(line(bay,.019,ax),line(row,.013,ay)),cwMask);
   metal=mix(metal,vec3(.156,.188,.21)+warm*(.089*sun+.18*spec)+.21*refl,cwMask);
   color=mix(windows,metal,clamp(riser,0.,1.));
   color+=cwFine*cwEdge*(vec3(.066,.087,.102)+warm*(.12*sun+.14*spec));
 `],
 ['color+=steel*module*vec3(.15,.20,.22);', 'color+=steel*module*vec3(.12,.15,.18)*(1.-.85*cwFine);'],
 ['if(style==6.)color+=vec3(.107,.147,.185)*(.67+.47*graze);', `
   if(style==6.)color+=vec3(.107,.147,.185)*(.67+.47*graze);
   // Satin mullions integrate the reflected colour over a wider cone.
   float cwAlong=dot(at.xz,vec2(N.z,-N.x));
   float cwFoot=max(.0001,fwidth(cwAlong));
   float cwGrain=(rnd(floor(vec2(cwAlong*96.,at.y*3.)))-.5)*
                 (1.-smoothstep(.002,.014,cwFoot));
   vec3 cwSheen=vec3(.113,.173,.24);
   if(hasEnv)cwSheen=min(textureLod(lowEnv,R,4.1+cwGrain).rgb,vec3(1.25));
   float cwSplice=line(at.y*levels/H,.004,max(.0002,eps*levels/H));
   float cwFlash=line(at.y*levels/H-.007,.0016,max(.0002,eps*levels/H));
   vec3 cwTrim=color*vec3(.66,.79,.93)+.43*cwSheen+vec3(.052,.053,.056);
   cwTrim*=1.+.13*cwGrain-.62*cwSplice;
   cwTrim+=vec3(.14,.148,.16)*cwFlash;
   color=mix(color,cwTrim,1.-smoothstep(95.,360.,dist));
 `]
]

/** Apply once to the district-facade fragment, before creating a ShaderMaterial. */
export function enhanceFacade(source) {
 if (typeof source !== 'string') throw new TypeError('Expected a district fragment shader')
 for (const [match, replacement] of patches) {
   if (!source.includes(match) || source.indexOf(match) !== source.lastIndexOf(match))
     throw new Error('Incompatible or already enhanced facade shader near '+match.slice(0,28))
   source=source.replace(match,replacement)
 }
 return source
}
