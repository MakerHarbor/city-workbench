import {applyLoftCorrection} from './loft-fit.mjs'
// A circular tube with paired diagonal columns at both ends. All distances are
// in metres. No global scene, camera, network access or external geometry.
const tau = Math.PI*2
const clamp = (x,a,b) => Math.min(b,Math.max(a,x))
const mix = (a,b,t) => a+(b-a)*t
function range(name,number,min,max,integer=false) {
  if (!Number.isFinite(number)||number<min||number>max||(integer&&!Number.isInteger(number))) {
    throw Error('Invalid loft '+name)
  }
  return number
}

function footprint(feature) {
  const g=feature?.geometry, p=g?.coordinates?.[0]
  if (g?.type!=='Polygon'||!Array.isArray(p)||p.length<4||p.length>20001||
      p.some(a=>!Array.isArray(a)||!a.slice(0,2).every(x=>Number.isFinite(x)&&Math.abs(x)<1e5)||a.length<2)||
      p[0][0]!==p.at(-1)[0]||p[0][1]!==p.at(-1)[1]) throw Error('Expected a closed local-m loft footprint')
  let area=0,x=0,y=0
  const [x0,y0]=p[0]
  for (let i=1;i<p.length;i++) {
    const a=p[i-1][0]-x0,b=p[i-1][1]-y0,c=p[i][0]-x0,d=p[i][1]-y0,k=a*d-b*c
    area+=k
    x+=(a+c)*k
    y+=(b+d)*k
  }
  if (Math.abs(area)<2) throw Error('Degenerate loft footprint')
  const center=[x0+x/(3*area),y0+y/(3*area)]
  return {center,diameter:Math.sqrt(4*Math.abs(area)/tau)}
}

// Hermite sections join with continuous tangent at the measured diameters.
// A photo can bend each interval, but cannot move a structural anchor or
// invert the taper. Fit one coefficient per interval to avoid tracing noise.
function silhouette(anchors,photo,baseline) {
  const [[,d0],[peak,max],[hall,top],[height]]=anchors
  const slopes=[2*(max-d0)/peak,0,-Math.min(2*(max-top)/(hall-peak),top/(height-hall)),-1.38*top/(height-hall)]
  const sections=anchors.slice(1).map(([y1,d1],i)=>{
    const [y0,d0]=anchors[i],span=y1-y0
    const at=t=>mix(d0,d1,t*t*(3-2*t))+span*t*(1-t)*((1-t)*slopes[i]-t*slopes[i+1])
    return {y0,y1,at,fit:0,weight:0,samples:0}
  })
  const weight=t=>16*(t*(1-t))**2
  const values=y=>{
    const section=sections.find(s=>y<=s.y1)??sections.at(-1)
    const t=clamp((y-section.y0)/(section.y1-section.y0),0,1)
    return {section,d:section.at(t),w:weight(t)}
  }
  let diameter=y=>{
    const {section,d,w}=values(y)
    return d+w*section.fit
  }
  const stats={samples:0,used:0,rejected:0,coefficients:[],beforeRmsM:null,afterRmsM:null}
  if (photo) {
    const scale=photo.widthBaseline==='max'?max:d0
    const rows=[]
    for (const [elevation,ratio] of photo.profile) {
      const y=elevation*height,observed=ratio*scale
      const {section,d,w}=values(y),delta=observed-d
      stats.samples++
      if (Math.abs(observed-baseline(y))>max*.18) {stats.rejected++;continue}
      rows.push({y,observed})
      if (w<.02) continue
      const confidence=Math.min(1,.055*max/Math.max(1e-6,Math.abs(delta)))
      section.fit+=delta*w*confidence
      section.weight+=w*w*confidence
      section.samples++
      stats.used++
    }
    for (const [i,s] of sections.entries()) {
      const limit=.055*max
      s.fit=clamp(s.fit/(.45+s.weight),-limit,limit)
      // A single silhouette may have perspective distortion. Preserve the
      // sign of the slope of each cubic plus the small quartic correction.
      const dir=i===0?1:-1
      for(let n=0;n<12;n++) {
        let valid=true,previous=s.at(0)
        for(let j=1;j<=96;j++) {
          const t=j/96,v=s.at(t)+s.fit*weight(t)
          if(dir*(v-previous)<-1e-8){valid=false;break}
          previous=v
        }
        if(valid)break
        s.fit=n===11?0:s.fit*.5
      }
      stats.coefficients.push({range:[s.y0,s.y1],samples:s.samples,offsetM:s.fit})
    }
    if(photo.refinement) {
      diameter=applyLoftCorrection(anchors,diameter,photo.refinement)
      stats.refinement=photo.refinement.method
    }
    if(rows.length) {
      const rms=f=>Math.sqrt(rows.reduce((sum,o)=>sum+f(o)**2,0)/rows.length)
      stats.beforeRmsM=rms(o=>o.observed-baseline(o.y))
      stats.afterRmsM=rms(o=>o.observed-diameter(o.y))
    }
  }
  return {diameter,stats}
}

// Batch the partitions by optical properties. Independent vertices retain
// the folded edge even when a downstream exporter rebuilds the normals.
function batch(T,group) {
  const buckets=new Map()
  function surface(name,hex,metalness,roughness,emissive=0,power=0) {
    const color=new T.Color(hex)
    const material=new T.MeshStandardMaterial({vertexColors:true,metalness,roughness,emissive,
      emissiveIntensity:power,side:T.DoubleSide})
    material.name=name
    const positions=[],indices=[],colors=[]
    buckets.set(name,{positions,indices,colors,material})
    return (a,b,c,d,tint=1,topTint=tint)=>{
      const n=positions.length/3
      positions.push(...a,...b,...c)
      indices.push(n,n+1,n+2)
      if(d){positions.push(...d);indices.push(n,n+2,n+3)}
      for(let i=0;i<(d?4:3);i++) {
        const f=i<2?tint:topTint
        colors.push(f*color.r,f*color.g,f*color.b)
      }
    }
  }
  function finish() {
    let triangles=0
    for(const [name,{positions,indices,colors,material}] of buckets) {
      if(!indices.length){material.dispose();continue}
      const g=new T.BufferGeometry()
      g.setAttribute('position',new T.BufferAttribute(new Float32Array(positions),3))
      g.setAttribute('color',new T.BufferAttribute(new Float32Array(colors),3))
      g.setIndex(indices)
      g.computeVertexNormals()
      const mesh=new T.Mesh(g,material)
      mesh.name=group.name+'/'+name
      if (['folded-column-face','column-return','lantern-ribs'].includes(name)) mesh.userData.frame=true
      group.add(mesh)
      triangles+=indices.length/3
    }
    return {meshes:group.children.length,triangles}
  }
  return {surface,finish}
}

/**
 * spec supplies metric constraints, never vertices. The geometry is local
 * about its own axis, placed by area centroid in the parent coordinate frame.
 * Photo profile rows are [fraction above ground, width / reference width].
 */
export function loft(T,spec,features,lod=0) {
  if(spec?.kind!=='loft'||typeof spec.id!=='string'||!spec.id.trim()||!features?.has(spec.id)) {
    throw Error('A loft needs a known footprint id')
  }
  const {id}=spec,feature=features.get(id),tags=feature?.properties??{}
  const {center,diameter:site}=footprint(feature)
  const H=range('height',spec.height??Number(tags.height),30,1200)
  const upper=range('occupiedHeight',spec.occupiedHeight??H*.86,.6*H,.96*H)
  const levels=range('levels',spec.levels??Number(tags['building:levels']??clamp(Math.round(upper/4.6),8,220)),8,220,true)
  const max=range('maxDiameter',spec.maxDiameter??site,8,250)
  const base=range('baseDiameter',spec.baseDiameter??max*.9,.5*max,max)
  const apex=range('upperDiameter',spec.upperDiameter??max*.52,.23*max,.95*max)
  const widest=range('maxLevel',spec.maxLevel??Math.max(4,Math.round(.36*levels)),3,levels-2,true)
  const count=range('columns',spec.columns??2*clamp(Math.round(Math.PI*max/7.2),6,48),12,112,true)
  if(count%2)throw Error('Loft column count must be even for diagonal pairs')
  const width=range('faceWidth',spec.faceWidth??Math.min(.36,.23*Math.PI*apex/count),.03,Math.min(2,.45*Math.PI*apex/count))
  const offset=range('rotation',spec.rotation??0,-tau,tau)
  const occupancy=range('occupancy',spec.occupancy??.42,0,1)
  const lobbyLevels=clamp(Math.round(levels*.045),1,4)
  const lobby=upper*(lobbyLevels+.65)/(levels-.35)
  const pitch=(upper-lobby)/(levels-lobbyLevels-1)
  const floor=i=>i<=lobbyLevels?lobby*i/lobbyLevels:lobby+(i-lobbyLevels)*pitch
  const peak=floor(widest-1)
  // Upper typical diameter is measured but its exact elevation rarely is.
  // Interpolate that crossing only on the visible, descending upper flank.
  let sectionHeight=upper
  const obs=spec.photo?.profile
  const baseline=silhouette([[0,base],[peak,max],[upper,apex],[H,0]]).diameter
  if(spec.photo!=null) {
    if(!Array.isArray(obs)||!obs.length||obs.length>1000||
       !['max','base',undefined].includes(spec.photo.widthBaseline))throw Error('Invalid loft photo profile')
    for (const row of obs) {
      if (!Array.isArray(row)||row.length!==2) throw Error('Invalid loft photo sample')
      range('photo height fraction',row[0],0,1)
      range('photo width fraction',row[1],0,3)
    }
    const ratio=apex/(spec.photo.widthBaseline==='max'?max:base)
    for(let i=1;i<obs.length;i++) {
      const [y,a]=obs[i-1],[z,b]=obs[i]
      if(z<=y)throw Error('Expected strictly increasing loft photo samples')
      if(Math.abs(a*apex/ratio-baseline(H*y))>max*.18||Math.abs(b*apex/ratio-baseline(H*z))>max*.18)continue
      if(a>=ratio&&b<ratio&&z>y&&z-y<.09) {
        const estimate=H*mix(y,z,(a-ratio)/(a-b))
        if(estimate>Math.max(peak+.06*H,upper-.07*H)&&estimate<=upper)sectionHeight=estimate
      }
    }
  }
  const anchors=[[0,base],[peak,max],[sectionHeight,apex],[H,0]]
  const {diameter,stats:photo}=silhouette(anchors,spec.photo,baseline)
  const group=new T.Group()
  group.name='loft/'+id
  group.position.set(center[0],0,-center[1])
  const {surface,finish}=batch(T,group)
  const detailed=spec.detail==='architectural'
  const skin=surface('vision-glass',0x6c93ab,.81,.11)
  const shade=surface('sunshades',0x7790a3,.58,.23)
  const spine=surface('shadow-gap',0x223745,.46,.31)
  const band=surface('spandrel',0x42617a,.66,.19)
  const aluminium=surface('anodised-frames',0x91a1ae,.62,.32)
  const silver=detailed?surface('folded-column-face',0xe4e5de,.71,.25,0xffe5bc,.19):surface('folded-column-face',0xe6ebeb,.47,.24,0xffedcd,.32)
  const flank=detailed?surface('column-return',0x969faa,.77,.34):surface('column-return',0x8b9aa8,.60,.29)
  const lit=detailed?[
    surface('occupied-amber',0xaa866e,.07,.67,0xffba72,.225),
    surface('occupied-ivory',0xb8aea3,.08,.64,0xffe1ac,.175),
    surface('occupied-cool',0x96afbe,.09,.58,0xcbe2ff,.108),
    surface('occupied-dim',0x776e67,.08,.72,0xffcea2,.086)]:[
    surface('occupied-amber',0xb49e82,.6,.16,0xffbf8c,.145),
    surface('occupied-ivory',0xb9b9b0,.58,.17,0xffe7bd,.11),
    surface('occupied-cool',0x8ca9b8,.63,.14,0xc4e7ff,.095),
    surface('occupied-dim',0x7f8a8c,.64,.15,0xf8cba4,.049)]
  const strips=surface('ceiling-lights',0xdeb779,.14,.47,0xffdfaa,.94)
  const hallGlass=surface('atrium-glass',0x628699,.7,.12,0xcb9360,.055)
  const hallLight=detailed?surface('atrium-warm-glass',0x9c9c8d,.55,.157,0xffac5a,.092):surface('atrium-warm-glass',0xbc9e79,.54,.17,0xffb569,.17)
  const crownGlass=surface('lantern-glass',0x6391b8,.73,.11,0xffdcac,.03)
  const crownGold=surface('lantern-highlights',0xa7bbc2,.65,.125,0xffcd91,.125)
  const crownSteel=detailed?surface('lantern-ribs',0xe8e8e4,.69,.22,0xffe9c9,.215):surface('lantern-ribs',0xf2f7fe,.39,.21,0xffe5bd,.47)
  const stone=surface('paving',0x7c8085,.09,.75)
  const brushed=detailed&&surface('brushed-steel',0xd6d7d0,.72,.31,0xffd6a7,.075)
  const lip=detailed&&surface('polished-bevel',0xeae8e5,.86,.166,0xffecca,.19)
  const cove=detailed&&surface('recessed-led',0xffd894,.38,.275,0xffd19f,.91)
  const louvers=detailed&&surface('louvers',0xa4b4bb,.54,.325)
  const rebate=detailed&&surface('gasket',0x1c2935,.36,.52)
  const lining=detailed&&surface('recess',0x475760,.18,.68)
  const wall=detailed&&surface('partitions',0x77888f,.11,.66)
  const blinds=detailed&&surface('screen-fabric',0x9ca69f,.07,.76)
  const warmShade=detailed&&surface('screen-warm',0xbcb395,.09,.72,0xffdc9b,.12)
  const ceiling=detailed&&surface('ceiling',0x808886,.21,.54)
  const lamps=detailed&&surface('pendants',0xfff1d9,.15,.31,0xffdbad,1.93)
  const coolLamps=detailed&&surface('task-lights',0xebeefd,.16,.33,0xe6f2ff,1.39)
  const step=tau/count,pairs=count/2
  let seed=17
  for(const c of id)seed=Math.imul(seed,31)+c.charCodeAt(0)|0
  const rnd=(a,b=0,c=0)=>{
    let v=seed^Math.imul(a+47,73856093)^Math.imul(b+23,19349663)^Math.imul(c+7,83492791)
    v=Math.imul(v^(v>>>16),0x7feb352d)
    v=Math.imul(v^(v>>>15),0x846ca68b)
    return ((v^(v>>>16))>>>0)/4294967296
  }
  const point=(a,y,r)=>[r*Math.cos(a+offset),y,-r*Math.sin(a+offset)]
  const radius=y=>.5*diameter(y)
  const depth=Math.min(.58,width*1.5,.045*apex)
  const glass=y=>radius(y)-depth
  function pane(material,a,b,y,z,out=0,f=1,h=f) {
    const r=glass(y)+out,s=glass(z)+out
    material(point(a,y,r),point(b,y,r),point(b,z,s),point(a,z,s),f,h)
  }
  function ring(material,y,z,r,s,n=count,tint=1) {
    for(let i=0;i<n;i++) {
      const a=i*tau/n,b=(i+1)*tau/n
      material(point(a,y,r),point(b,y,r),point(b,z,s),point(a,z,s),tint)
    }
  }
  // The exposed face is a shallow folded stainless steel sheet. The walls
  // behind the folds give the fins depth on grazing views.
  function column(a,b,y,z,r,s,w,v,ret,material=silver) {
    if(detailed) {
      // Folded returns and two narrow bevels catch grazing reflections.
      // All seams sit beneath the outer structural envelope.
      const edge=(angle,h,R,W)=>{
        const at=(u,v)=>point(angle+u*W/R,h,R-v)
        return [at(-.5,ret),at(-.5,.245*W),at(-.411,.128*W),at(0,0),
          at(.411,.128*W),at(.5,.245*W),at(.5,ret)]
      }
      const lo=edge(a,y,r,w),hi=edge(b,z,s,v)
      const tint=.93+.07*rnd(Math.round(y),Math.round(a/step),98)
      const faces=[flank,lip,material,material===silver?brushed:material,lip,flank]
      for(let i=0;i<6;i++)faces[i](lo[i],lo[i+1],hi[i+1],hi[i],tint*.94,tint)
      // A narrow recessed strip on the inside face catches the dusk light.
      if(material===silver&&y>=lobby) {
        const bevel=(angle,h,R,W)=>point(angle-.095*W/R,h,R-W*.018)
        cove(bevel(a,y,r,w),lo[3],hi[3],bevel(b,z,s,v),.88)
      }
      // A dark compression joint crosses each cladding cassette.
      const seam=hi.map((p,i)=>p.map((u,n)=>mix(u,lo[i][n],.008)))
      for(let i=1;i<5;i++) {
        const proud=q=>[q[0]*1.00009,q[1],q[2]*1.00009]
        rebate(proud(seam[i]),proud(seam[i+1]),proud(hi[i+1]),proud(hi[i]),.8)
      }
      return
    }
    const section=(angle,h,R,W)=>{
      const f=.5*W/R
      return [point(angle-f,h,R-ret),point(angle-f,h,R-W*.19),point(angle,h,R),
        point(angle+f,h,R-W*.19),point(angle+f,h,R-ret)]
    }
    const p=section(a,y,r,w),q=section(b,z,s,v)
    for(let j=0;j<4;j++) {
      const m=j===0||j===3?flank:material
      m(p[j],p[j+1],q[j+1],q[j],j===1?.92:1)
    }
  }

  // Circular portico. The source ring controls placement and extent of the
  // forecourt while the column radius comes from the typical section.
  const apron=Math.max(base*.515,Math.min(site*.5,base*.65))
  const slab=Math.min(.32,.025*lobby)
  if(lod>0){
    // Re-sample the same fitted surface. Recomputing 'levels' or 'widest'
    // would shift the lobby, peak diameter and photo correction in metres.
    const middle=lod===1
    // Lighting is seen through glazing at this scale. The LOD0 interior
    // emitter itself is too bright when moved to the outer envelope.
    const occupied=middle&&surface('occupied-glazing',0x67869c,.69,.19,0xffd294,.050)
    const n=middle?count:clamp(4*Math.ceil(count/8),12,32)
    const sector=tau/n
    const eave=.31*lobby
    const cap=H-.127*(H-upper)
    const samples=new Set([0,eave,lobby,upper,cap,H,...anchors.map(a=>a[0])])
    for(let i=0;i<anchors.length-1;i++){
      const a=anchors[i][0],b=anchors[i+1][0]
      const parts=middle?[6,10,6][i]:[3,5,3][i]
      for(let j=1;j<parts;j++)samples.add(mix(a,b,j/parts))
    }
    if(middle)for(let k=lobbyLevels;k<levels-1;k++)samples.add(floor(k))
    const ys=[...samples].sort((a,b)=>a-b).filter((h,i,q)=>i===q.length-1||q[i+1]-h>1e-5)
    const glassR=h=>radius(h)-(middle?Math.min(.43*depth,.051*radius(h)):0)
    const outer=(i,h)=>point(i*sector,h,glassR(h))
    const tread=Math.max(base/2,glassR(slab))
    const baseEdge=Math.max(apron,tread)
    ring(stone,0,slab,baseEdge,baseEdge,n,.63)
    if(baseEdge>tread)ring(stone,slab,slab,baseEdge,tread,n,.91)
    let totalPanes=0,litPanes=0
    for(let j=1;j<ys.length;j++){
      const y=ys[j-1],z=ys[j],crown=y>=upper
      const level=lobbyLevels+Math.floor((y-lobby+.00001)/pitch)
      const floorEdge=middle&&y>=lobby&&y<upper&&Math.abs(y-floor(level))<.00001
      const sill=floorEdge?Math.min(y+pitch*.19,y+.62*(z-y)):y
      for(let i=0;i<n;i++){
        const a=outer(i,y),b=outer(i+1,y)
        const tone=.76+.21*rnd(i,level,2)
        if(z===H){
          crownSteel(a,b,[0,H,0],null,.87,1)
          continue
        }
        if(floorEdge)band(a,b,outer(i+1,sill),outer(i,sill),.72)
        const on=middle&&!crown&&y>=lobby&&rnd(level,Math.floor(i/3),4)<occupancy*.55
        const material=crown?crownGlass:on?occupied:skin
        material(outer(i,sill),outer(i+1,sill),outer(i+1,z),outer(i,z),tone*.83,tone)
        totalPanes++
        if(on)litPanes++
        if(!middle||crown&&i%2)continue
        // Retain portal pairs and converging fins as folded ribbons. Both
        // ends are evaluated at the same angular station as the next span.
        const angle=h=>{
          const pair=i%2?-.5:.5
          const toe=(1-clamp(h/lobby,0,1))*.5*(i%2?-1:1)
          const head=pair*clamp((h-(upper-pitch*2))/(pitch*2),0,1)
          return sector*(i+toe+head)
        }
        const fold=h=>{
          const w=Math.min(width*.5,.2*radius(h)*sector)
          const edge=sign=>point(angle(h)+sign*w/radius(h),h,glassR(h))
          return [edge(-1),point(angle(h),h,radius(h)),edge(1)]
        }
        const lo=fold(y),hi=fold(z)
        silver(lo[0],lo[1],hi[1],hi[0],.91)
        silver(lo[1],lo[2],hi[2],hi[1],.74)
      }
    }
    const totals=finish()
    const metrics={kind:spec.kind,id,center,height:H,occupiedHeight:upper,levels,anchors,photo,
      siteDiameter:site,litPanes,totalPanes,radialSegments:n,sectionHeights:ys,...totals}
    return {group,replace:[id],metrics,diameterAt:diameter}
  }
  for(let j=0;j<3;j++) {
    const r=mix(apron,base*.5,j/3),s=mix(apron,base*.5,(j+1)/3)
    ring(stone,j*slab/3,(j+1)*slab/3,r,r,count*2,.61)
    ring(stone,(j+1)*slab/3,(j+1)*slab/3,r,s,count*2,.95)
  }
  const eave=lobby*.31,nose=Math.min(apron,base*(detailed?.507:.548))
  const entrance=glass(eave)*.95
  ring(aluminium,eave,eave,nose,entrance,count*2)
  ring(spine,eave-slab*.67,eave,nose,nose,count*2)
  ring(strips,eave-slab*.9,eave-slab*.67,nose,nose,count*2)
  ring(aluminium,eave-slab*.9,eave-slab*.9,entrance,nose,count*2)
  for(let j=0;j<count*2;j++) {
    const a=j*step*.5,b=a+step*.5
    const panel=rnd(j,83)>.35?hallGlass:hallLight
    panel(point(a,0,entrance),point(b,0,entrance),point(b,eave,entrance),point(a,eave,entrance),.55,1)
    const r=entrance+.025
    aluminium(point(a,0,r),point(a+step*.025,0,r),point(a+step*.025,eave,r),point(a,eave,r))
    if(detailed) {
      const h=eave*.55
      aluminium(point(a,h,r),point(b,h,r),point(b,h+.014*eave,r),point(a,h+.014*eave,r),.44)
      const lipY=eave-slab
      const over=Math.max(0,Math.cos(4*((a+b)/2)))**3
      if(over>.14) {
        const end=(angle)=>mix(nose,apron,.86*Math.max(0,Math.cos(4*angle))**3)
        const g=point(a,lipY,nose),f=point(b,lipY,nose)
        const u=point(a,lipY-.14,end(a)),v=point(b,lipY-.14,end(b))
        hallGlass(g,f,v,u)
        louvers(g,point(a+step*.026,lipY,nose),point(a+step*.026,lipY-.14,end(a)),u)
        strips(u,v,[v[0],v[1]-.054,v[2]],[u[0],u[1]-.054,u[2]])
      }
    }
  }

  // At the portal a pair of oblique columns crosses the next pair, then
  // opens into two vertical columns. End nodes coincide exactly by design.
  const crossing=detailed?lobby:mix(eave,lobby,.6)
  const portalTop=detailed?floor(Math.min(lobbyLevels+Math.ceil(levels*.05),levels-3)):lobby
  for(let i=0;i<pairs;i++) {
    const a=(2*i+.5)*step,b=a+2*step,m=a+step
    const r=glass(eave),s=glass(crossing),t=glass(portalTop)
    const p=point(a,eave,r),q=point(b,eave,r),u=point(m,crossing,s)
    const l=point(m-step*.5,portalTop,t),v=point(m+step*.5,portalTop,t)
    if(detailed) {
      // The diagrid stands in front of the pavilion glazing. Offset the
      // curtain behind the lower columns and express each narrow transom.
      for(let col=0;col<4;col++) {
        const start=a+col*step/2,end=start+step/2
        for(let level=0;level<5;level++) {
          const y=mix(eave,crossing,level/5),z=mix(eave,crossing,(level+1)/5)
          const illuminated=level<2&&rnd(i,col,level+142)>.44
          const back=depth*.41
          pane(illuminated?hallLight:hallGlass,start,end,y,z,-back,.55,.92)
          pane(aluminium,start,end,y,mix(y,z,.026),.024-back,.58)
          pane(louvers,start,start+step*.011,y,z,.032-back,.54)
          if(illuminated)pane(strips,start+.061*step,end-.077*step,mix(y,z,.89),mix(y,z,.919),.021-back)
        }
      }
    } else {
      hallLight(p,q,u,null,.55,1)
      hallGlass(p,u,point(a-step,crossing,s),null,.73,1)
    }
    if(!detailed)hallGlass(u,v,l,null,.92,1)
    if(!detailed)hallGlass(u,point(m+2*step,crossing,s),point(m+1.5*step,lobby,t),v,.85,1)
    for(const dir of [-1,1]) {
      column(a,a+dir*step*.25,0,eave,radius(0),radius(eave),width*1.5,width*1.16,depth*1.12)
      column(a+dir*step*.25,a+dir*step,eave,crossing,radius(eave),radius(crossing),width*1.16,width,depth*1.12)
      column(m,m+dir*.5*step,crossing,portalTop,radius(crossing),radius(portalTop),width,width,depth*1.12)
    }
  }

  if(detailed)ring(lining,lobby,lobby,glass(lobby)-.46*depth,glass(lobby)+.03,count*2)
  let totalPanes=0,litPanes=0
  const serviceEvery=Math.max(12,Math.round(65/pitch))
  const last=levels-1
  const lowerNode=floor(Math.max(lobbyLevels+1,last-Math.max(1,Math.round(levels*.074))))
  function officeBay(k,i,y,z,a,b,on,lamp,service,unit) {
    const h=z-y,check=rnd(k,i,200)
    const sill=y+h*.075,head=y+h*.745
    const back=Math.min(h*.55,glass(z)*.131)
    const tiles=step*glass(y)>3.1?3:2
    const rail=Math.min(step*.019,.027/glass(z))
    const screen=check<.18||rnd(k,unit,203)<.27
    // A floor, soffit and side reveals close each bay behind the clear
    // skin. Lights are recessed rather than painted on the window plane.
    function ledge(mat,s,t,x,near,far,value=1) {
      const r=glass(x)
      mat(point(s,x,r-near),point(t,x,r-near),point(t,x,r-far),point(s,x,r-far),value,value*.72)
    }
    for(const edge of [a,b]) {
      const r=glass(sill),s=glass(head)
      const angle=edge===a?edge+rail*.35:edge-rail*.35
      lining(point(angle,sill,r),point(angle,sill,r-back),point(angle,head,s-back),point(angle,head,s),.4,.91)
    }
    if(on) {
      const light=lamp===lit[2]?coolLamps:lamps
      const left=mix(a,b,.08+.11*rnd(i,k,210)),right=mix(a,b,.74+.16*rnd(i,k,211))
      const drop=.012+.087*rnd(k,unit,218)
      const h0=head-drop*h
      ledge(light,left,right,h0,back*.38,back*.48)
      pane(light,left,right,h0,h0+.012*h,-back*.38)
      if(check>.44)ledge(light,left,right,h0,back*.75,back*.81)
    }
    for(let j=0;j<tiles;j++) {
      const l=mix(a,b,j/tiles),r=mix(a,b,(j+1)/tiles)
      const sample=rnd(i,k,j+225)
      const f=.81+.17*sample,g=.59+.36*rnd(i,k,j+249)
      // Unitized vision panels share front boundary vertices. In contrast,
      // the opaque frit, gasket, and blind are at three different depths.
      totalPanes++
      pane(skin,l,r,sill,head,0,f*.93,f)
      pane(band,l,r,y,sill,0,.45*g,.83*g)
      pane(band,l,r,head,z,0,f*.84,g*.71)
      pane(rebate,l,r,head,head+.009*h,.018)
      pane(rebate,l,r,y,y+.006*h,.019)
      pane(aluminium,l-rail,l+rail,sill,z,.021,.46,.77)
      ledge(lining,l,r,sill,0,back,.69)
      ledge(ceiling,l,r,head,0,back,on?.95:.42)
      const occupied=on&&sample>.077
      if(occupied)litPanes++
      pane(occupied?lamp:lining,l,r,sill,head,-back,g*.28,g)
      if(screen||sample>.928) {
        const drop=.19+.76*rnd(i,k,234+j)
        const low=mix(sill,head,1-drop)
        const inset=.13*back
        pane(occupied?warmShade:blinds,l,r,low,head,-inset,.88*g,.44*g)
        pane(aluminium,l,r,low,low+.009*h,-inset*.88,.86)
      }
      if(!service&&sample>.36) {
        const x=mix(l,r,.11+.17*check),end=mix(l,r,.77+.17*rnd(j,k,i+205))
        const work=mix(sill,head,.19+.13*rnd(k,unit,212))
        ledge(wall,l,r,work,back*.48,back*.89)
        pane(rebate,x,end,work,work+h*(.059+.055*sample),-back*.68,.52)
      }
    }
    if(service) {
      for(let n=0;n<10;n++) {
        const t=mix(sill,head,(n+.14)/10)
        pane(louvers,a,b,t,t+h*.024,.051,.52,.91)
        ledge(rebate,a,b,t,-.051,.062,.68)
      }
    }
  }
  for(let k=lobbyLevels;k<last;k++) {
    const y=floor(k),z=floor(k+1)
    const service=detailed
      ? [1/3,2/3,.927].some(r=>k===Math.round(r*last))
      : (k-lobbyLevels+2)%serviceEvery===0&&k<last-2
    const head=mix(y,z,service?.4:.735),sill=mix(y,z,.064)
    const bright=clamp(occupancy+(rnd(k,6)-.5)*.62,0,1)
    const groupSize=2+Math.floor(rnd(k,5)*4),shift=Math.floor(rnd(k,18)*count)
    for(let i=0;i<count;i++) {
      const a=i*step,b=a+step,m=a+.5*step
      const unit=Math.floor(((i+shift)%count)/groupSize)
      const on=!service&&occupancy>0&&(occupancy===1||rnd(k,unit,4)<bright)
      const lamp=on?lit[Math.floor(rnd(k,unit,15)*lit.length)]:skin
      if(detailed) {
        officeBay(k,i,y,z,a,b,on,lamp,service,unit)
        if(y>=portalTop) {
          const paired=a+(i%2?-1:1)*.5*step
          const angle=h=>mix(a,paired,clamp((h-lowerNode)/(upper-lowerNode),0,1))
          column(angle(y),angle(z),y,z,radius(y),radius(z),width,width,depth+.035)
        }
        continue
      }
      const strength=.74+.24*rnd(i,k,2)
      for(let j=0;j<2;j++) {
        const left=a+step*j*.5,right=left+.5*step
        const brightPane=on&&rnd(k,i,j+25)>.11
        const mat=brightPane?lamp:skin
        const f=strength*(.91+.15*rnd(k,i,j+7))
        const blind=(!service&&rnd(k,unit,13)>.77)?mix(sill,head,.42+.48*rnd(k,i,j+11)):head
        totalPanes++
        if(brightPane)litPanes++
        // Recessed dark lower zone and lit clerestory. Shadows group by
        // tenant, with individual blind and workstation heights.
        const cut=mix(sill,blind,.18+.19*rnd(k,i,j+21))
        pane(brightPane?band:mat,left,right,sill,cut,0,f*.37,f*.53)
        pane(mat,left,right,cut,blind,0,f*.45,f)
        if(brightPane&&rnd(k,i,32+j)>.38) {
          const x=mix(left,right,.16+.3*rnd(k,i,34+j))
          pane(spine,x,x+step*.021,cut,mix(cut,blind,.62),.032)
          pane(band,x,x+step*.136,cut,mix(cut,blind,.19),.041)
        }
        if(blind<head)pane(shade,left,right,blind,head,0,f*.83,f)
        if(brightPane&&blind===head&&rnd(k,i,j+9)>.18) {
          pane(strips,mix(left,right,.11),mix(left,right,.89),mix(sill,head,.912),head,.035,.78)
        }
        pane(band,left,right,head,z,0,f*.68,f)
        pane(spine,left,right,y,sill)
      }
      pane(aluminium,m-step*.009,m+step*.009,sill,head,.034,.67)
      pane(aluminium,a,b,head,head+.021*pitch,.045,.58)
      if(service) {
        for(let n=0;n<7;n++) {
          const h=mix(head,z,(n+.3)/7)
          pane(spine,a,b,h,h+pitch*.049,.065)
        }
      }
      const paired=a+(i%2?-1:1)*.5*step
      const angle=h=>mix(a,paired,clamp((h-lowerNode)/(upper-lowerNode),0,1))
      column(angle(y),angle(z),y,z,radius(y),radius(z),width,width,depth+.035)
    }
  }

  // Dark sky hall with offset diamond nodes, folded silver fins and
  // staggered glazing seams. Subdivide each inclined member to follow
  // the same photo-constrained envelope as the body.
  const capY=H-(H-upper)*.127
  const rows=clamp(Math.round((capY-upper)/(tau*apex/count*6)),2,7)
  const divisions=detailed?9:6,steps=rows*divisions
  const inset=h=>Math.min(depth,.062*radius(h))
  const capSkin=h=>radius(h)-inset(h)
  for(let j=0;j<steps;j++) {
    const y=mix(upper,capY,j/steps),z=mix(upper,capY,(j+1)/steps)
    const r=radius(y),s=radius(z),midY=mix(y,z,.967)
    const shift=j/divisions
    const bright=detailed
      ? [1,2,7,11,12,13].includes(j)&&j<steps-1
      : j%divisions===1||j%divisions===4
    for(let i=0;i<count*2;i++) {
      const a=i*step*.5,b=a+.5*step
      const mat=bright&&rnd(Math.floor(i/2),j,9)>(detailed?.53:.38)?crownGold:crownGlass
      const v=.59+.41*rnd(i,j,55)
      const p=point(a,y,capSkin(y)),q=point(b,y,capSkin(y))
      const u=point(b,midY,capSkin(midY)),w=point(a,midY,capSkin(midY))
      const tip=point((a+b)*.5,mix(y,midY,.55),mix(capSkin(y),capSkin(midY),.55)+(detailed?.0013:.006)*r)
      if(detailed&&mat===crownGold) {
        const h=mix(y,midY,.67),f=mix(y,midY,.714)
        const x=capSkin(h)+.002*r,v=capSkin(f)+.002*r
        strips(point(a,h,x),point(b,h,x),point(b,f,v),point(a,f,v),.91)
      }
      mat(p,q,tip,null,v*.61,v)
      mat(q,u,tip,null,v*.72,v*.84)
      mat(u,w,tip,null,v,v*.8)
      mat(w,p,tip,null,v*.73,v*.65)
      band(w,u,point(b,z,capSkin(z)),point(a,z,capSkin(z)),.47)
      if(i%2===0) {
        const j0=capSkin(y)+r*.005,j1=capSkin(z)+s*.005
        aluminium(point(a,y,j0),point(a+.028*step,y,j0),point(a+.028*step,z,j1),point(a,z,j1),.85)
      }
    }
    const limit=detailed?.315:.26
    const w=Math.min(width*1.3,limit*r*step),v=Math.min(width*1.3,limit*s*step)
    for(let i=0;i<pairs;i++) {
      const a=(i*2+.5)*step
      for(const d of [-1,1]) {
        const b=a+d*shift*step,c=b+d*step/divisions
        column(b,c,y,z,r,s,w,v,inset(z)*1.15,crownSteel)
      }
    }
    if(bright)ring(aluminium,y,y+.09,capSkin(y)+r*.007,capSkin(y+.09)+r*.007,count*2,.92)
  }
  for(let i=0;i<pairs;i++) {
    const a=(2*i+.5)*step,b=a+2*step,r=radius(capY)
    const tip=point(0,H,0),k=point(a,capY,r),l=point(a+step,capY,r*.88),m=point(b,capY,r)
    crownSteel(k,l,tip,null,.93,1)
    flank(l,m,tip,null,.59,1)
  }
  ring(spine,capY,capY,capSkin(capY)*.82,radius(capY),count*2)
  if(detailed) {
    // The tip begins with a slim flash and a lower service annulus.
    for(const t of [.0,.041,.27]) {
      const h=mix(capY,upper,t),r=radius(h)
      ring(t===0?brushed:louvers,h-.045,h+.035,r*.962,r*.962,count*2)
    }
  }

  const totals=finish()
  if(detailed) {
    for(const mesh of group.children) {
      const m=mesh.material
      if(m.name==='vision-glass')Object.assign(m,{opacity:.47,transparent:true,depthWrite:false,side:T.FrontSide})
      if(m.name==='brushed-steel'||m.name==='polished-bevel')mesh.userData.frame=true
    }
  }
  const profile=Array.from({length:41},(_,i)=>[i/40,diameter(H*i/40)/max])
  const metrics={kind:spec.kind,id,center,height:H,occupiedHeight:upper,levels,columns:count,
    pairedColumns:pairs,anchors,profile,photo,siteDiameter:site,litPanes,totalPanes,crownRows:rows,...totals}
  return {group,replace:[id],metrics,diameterAt:diameter,officeGrid:[lobby,pitch,upper]}
}
