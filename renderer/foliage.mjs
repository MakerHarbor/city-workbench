// A Y-up street planting pass. Keep the geometry stable across all camera samples.
function sequence(id) {
  let s = 2166136261
  for (const c of String(id)) s = Math.imul(s ^ c.charCodeAt(0), 16777619)
  return () => ((s = (Math.imul(s,1664525) + 1013904223) >>> 0) / 4294967296)
}
export function planFoliage(trees,ground=0,lamps=[]) {
  if (!Number.isFinite(ground)) throw Error('Expected a finite ground plane')
  const wood=[], sprays=[], bounds=[]
  const shade=[]
  for (const {x,z,id,r,shrub=false} of trees) {
    if (![x,z,r].every(Number.isFinite) || r <= 0 || id == null) throw Error('Invalid planting centre, radius or ID')
    const random=sequence(id)
    // Spreading shade trees, compact oval trees and looser, upright crowns.
    const habit=random(), spread=habit<.48?1.13:habit<.85?.97:.82
    const width=r*spread, depth=width*(.78+.25*random())
    const height=r*(habit<.48?.68:habit<.85?.91:1.12)
    const clear=shrub?-.12:2.43+random()*.93
    const y=ground+clear+height
    const a0=random()*6.283,green=.73+.49*random(),warm=random()
    const base=[x,ground-.68,z], fork=[x+.20*Math.sin(a0),ground+clear*.77,z+.16*Math.cos(a0)]
    const radius=shrub?.015:.085+.027*r
    const limb=(from,to,size)=>wood.push({from,to,size})
    limb(base,fork,radius)
    limb([x,ground-.12,z],[x+(fork[0]-x)*.19,ground+.47,z+(fork[2]-z)*.19],radius*1.38)
    const spine=[x+.23*Math.cos(a0),y+.22*height,z+.19*Math.sin(a0)]
    limb(fork,spine,radius*.67)
    const ext=[0,0,0]
    const count=shrub?6:habit>.85?11:14
    for(let j=0;j<count;j++) {
      const a=a0+j*2.39996+.43*random(), f=j/(count-1)
      const reach=(.63+.27*random())*Math.sqrt(1-f*f)
      const dx=reach*width*Math.cos(a), dz=reach*depth*Math.sin(a)
      const tip=[x+dx, y+height*(-.47+1.16*f+.26*(random()-.5)), z+dz]
      const start=f<.34?fork:fork.map((n,i)=>n+(spine[i]-n)*f*.91)
      const joint=[x+dx*.64, start[1]+(tip[1]-start[1])*(.34+random()*.36), z+dz*.53]
      limb(start,joint,radius*(.40-.18*f))
      limb(joint,tip,radius*(.23-.11*f))
      const exposure=(.47+.59*f+.24*random())*green
      for(let k=0;k<3;k++) {
        const angle=a+2.14*k
        const w=width*(.78+.43*random()),h=Math.min(w,height)*(.75+.42*random())
        const p=[tip[0]+w*.16*Math.cos(angle),tip[1]+(.12-random()*.27)*h,tip[2]+w*.16*Math.sin(angle)]
        const rot=[k===2?1.2+random()*.4:random()-.44,angle+.33*random(),random()-.52]
        const light=Math.max(0,...lamps.map(l=>1-((p[0]-l.x)**2+(p[1]-l.y)**2+(p[2]-l.z)**2)/49))
        const sun=Math.max(0,.876*Math.cos(a)-.48*Math.sin(a))*reach
        const key=(.76+.58*sun)*exposure*(shrub?1.19:1.)
        const rgb=[(.028+.021*warm)*key+.042*sun*sun+.123*light*light,
                   (.069+.016*warm)*key+.023*sun*sun+.075*light*light,
                   .023*key+.011+.014*light*light]
        sprays.push({p,w,h,rot,rgb,tile:Math.floor(random()*4)})
        // Envelope includes the full diagonal of the tilted spray, even transparent corners.
        const half=Math.hypot(w,h)/2
        ;[x,y,z].forEach((c,i)=>ext[i]=Math.max(ext[i],Math.abs(c-p[i])+half))
      }
    }
    bounds.push({x,y,z,rx:ext[0],ry:ext[1],rz:ext[2]})
    shade.push({x,y:ground,z,w:width*3.5,d:depth*3.1})
  }
  return {wood,sprays,shade,bounds}
}

// Four cutouts share one mip chain. Each twig carries a fan of clustered leaflets.
function leafAtlas(T) {
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=1024
  const ctx=canvas.getContext('2d'), random=sequence('sprays')
  for (let i=0;i<4;i++) {
    ctx.save()
    ctx.translate(256+512*(i%2),256+512*(i>>1))
    const n=39+i*4
    for(let j=0;j<n;j++) {
      const a=j*2.39996, d=(157+43*random())*Math.sqrt((j+.1)/n)
      const x=d*Math.cos(a),y=d*Math.sin(a)
      ctx.strokeStyle='rgb(79,62,46)'
      ctx.lineWidth=1.8
      ctx.beginPath();ctx.moveTo(0,110);ctx.quadraticCurveTo(x*.82,y*.32+34,x,y);ctx.stroke()
      const shade=.66+.34*random()
      for(let k=0;k<54;k++) {
        const angle=random()*Math.PI*2,dist=(29+15*random())*Math.sqrt(random())
        const len=6+random()*9, b=Math.min(255,Math.round(shade*(114+144*random()-y*.19)))
        ctx.fillStyle='rgb('+b+','+Math.round(b*.97)+','+Math.round(b*.85)+')'
        ctx.beginPath()
        ctx.ellipse(x+dist*Math.cos(angle),y+dist*Math.sin(angle),len,len*(.26+.16*random()),angle*.4+a*.6+random(),0,Math.PI*2)
        ctx.fill()
      }
    }
    ctx.restore()
  }
  const tex=new T.CanvasTexture(canvas)
  tex.minFilter=T.LinearMipmapLinearFilter
  tex.anisotropy=2
  return tex
}

export function createFoliage({T,city,trees,ground=0,lamps=[]}) {
  const {wood,sprays,shade,bounds}=planFoliage(trees,ground,lamps)
  if(!trees.length) return bounds
  const up=new T.Vector3(0,1,0)
  const transform=new T.Object3D()
  function instances(name,geometry,material,items,set) {
    const mesh=new T.InstancedMesh(geometry,material,items.length)
    mesh.name=name
    items.forEach((o,i)=>{
      set(o,i,mesh)
      transform.updateMatrix()
      mesh.setMatrixAt(i,transform.matrix)
    })
    city.add(mesh)
  }
  const bark=new T.ShaderMaterial({
    vertexShader:`
      varying vec3 base;
      void main(){
        vec3 n=normalize(mat3(instanceMatrix)*vec3(normal.x,0.,normal.z));
        float incidence=max(0.,dot(n,vec3(.876,.18,-.48)));
        base=vec3(.044,.037,.032)+vec3(.129,.073,.038)*incidence;
        base*=.61+.39*uv.y;
        gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      varying vec3 base;
      void main(){
        gl_FragColor=vec4(base,1.);
        #include <colorspace_fragment>
      }`
  })
  instances('Planting | trunk and forks', new T.CylinderGeometry(.55,1,1,7,1,true),bark,wood,({from,to,size})=>{
    const a=new T.Vector3(...from), b=new T.Vector3(...to), axis=b.clone().sub(a)
    transform.position.lerpVectors(a,b,.5)
    transform.scale.set(size,axis.length()+size*.8,size)
    transform.quaternion.setFromUnitVectors(up,axis.normalize())
  })
  const planes=new T.PlaneGeometry()
  planes.setAttribute('tile',new T.InstancedBufferAttribute(Float32Array.from(sprays,s=>s.tile),1))
  const leaves=new T.ShaderMaterial({
    side:T.DoubleSide,alphaToCoverage:true,uniforms:{atlas:{value:leafAtlas(T)}},
    vertexShader:`
      attribute float tile;
      varying vec2 st;
      varying vec3 albedo;
      varying vec3 ray;
      void main(){
        st=(uv+vec2(mod(tile,2.),floor(tile*.5)))*.5;
        albedo=instanceColor*(.64+.62*uv.y);
        vec4 point=modelMatrix*instanceMatrix*vec4(position,1.);
        ray=point.xyz-cameraPosition;
        gl_Position=projectionMatrix*viewMatrix*point;
      }`,
    fragmentShader:`
      uniform sampler2D atlas;
      varying vec2 st;
      varying vec3 albedo;
      varying vec3 ray;
      void main(){
        vec4 leaf=texture2D(atlas,st);
        float edge=clamp(fwidth(leaf.a)*.48,.10,.25);
        float alpha=smoothstep(.34-edge,.34+edge,leaf.a);
        if(alpha<.14) discard;
        vec3 viewDir=normalize(ray);
        float transmission=pow(max(0.,dot(viewDir,normalize(vec3(.876,.18,-.48)))),5.);
        vec3 col=leaf.rgb*albedo;
        col+=transmission*vec3(.118,.071,.012)*leaf.r*leaf.r;
        col=mix(vec3(.062,.091,.148),col,exp(-length(ray)*.00029));
        gl_FragColor=vec4(col,alpha);
        #include <colorspace_fragment>
      }`
  })
  instances('Planting | layered broadleaf',planes,leaves,sprays,({p,w,h,rot,rgb},i,mesh)=>{
    transform.position.set(...p)
    transform.rotation.set(...rot,'YXZ')
    transform.scale.set(w,h,1)
    mesh.setColorAt(i,new T.Color().setRGB(...rgb))
  })
  const shadow=new T.ShaderMaterial({
    transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,
    vertexShader:`
      varying vec2 st;
      void main(){
        st=uv*2.-1.;
        gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      varying vec2 st;
      void main(){
        vec2 delta=st+vec2(.21,.11);
        float contact=.58*exp(-dot(st,st)*93.);
        float ao=.44*(1.-smoothstep(.15,.765,length(delta)));
        gl_FragColor=vec4(.003,.007,.012,min(.83,contact+ao));
        #include <colorspace_fragment>
      }`
  })
  instances('Planting | contact and canopy shade',new T.PlaneGeometry(),shadow,shade,({x,y,z,w,d})=>{
    transform.position.set(x,y,z)
    transform.rotation.set(-Math.PI/2,0,0)
    transform.scale.set(w,d,1)
  })
  return bounds
}
