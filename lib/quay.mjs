// Scenery for the bundled, fictional district only.
import { demo } from './example.mjs'

export function adorn({quad, tri, box, ground}) {
  const {features, terrain} = demo()
  let seed = 8209
  function random() {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const top = (x0,y0,x1,y1,z,c,l='quay') =>
    quad(l,[x0,y0,z],[x1,y0,z],[x1,y1,z],[x0,y1,z],c)
  const solid = (x,y,w,d,h,c) => box('quay',x,y,-.86,w,d,h+.86,c)

  // The submerged grid continues to the southern edge of the cutaway.
  top(-248,-178,248,-108,.10,0x529c9e,'water')
  // Continue the exposed water section down to the modelled seabed on
  // three sides. The last five metres under the promenade slope to shore.
  const rim=[[-248,-113],[-248,-178],[248,-178],[248,-113]]
  for (let i=1;i<rim.length;i++) {
    const a=rim[i-1],b=rim[i]
    quad('water',[...a,-1],[...b,-1],[...b,.1],[...a,.1],0x3e7579)
  }
  for (let i=0;i<92;i++) {
    const x=random()*482-241, y=-118-random()*59
    const w=1+random()*5, a=.06+random()*.18
    tri('water',[x-w,y,.112],[x,y-a,.112],[x+w,y+.15,.112],i%4?0x76b1ac:0x97c6bc)
  }
  solid(0,-109,496,10,1.32,0xa7a295)
  for (let i=0;i<124;i++) {
    const x=-248+i*4
    top(x,-113.88,x+4,-104,1.334,i%3?0xdfcfb4:0xd8c7ac)
    if(i%2===0) box('quay',x+.4,-114.12,.06,.55,.36,1.38,0x817869)
  }
  solid(0,-113.77,496,.55,1.49,0xf0e3ca)
  for(let i=0;i<6;i++) {
    solid(0,-114.6-i*1.16,47-i*1.4,1.17,1.25-i*.17,i%2?0xd7c8b0:0xe8ddc6)
  }
  // Timber jetties, piles and small moored boats.
  function launch(x,y,s,color) {
    const outline=[[-1.6,-4],[1.6,-4],[1.6,2.4],[0,5],[-1.6,2.4]]
    const rim=outline.map(([u,v])=>[x+u*s,y+v*s,.94])
    const bottom=outline.map(([u,v])=>[x+u*s*.74,y+v*s*.87,.02])
    for(let i=0;i<5;i++) {
      const k=(i+1)%5
      quad('quay',bottom[i],bottom[k],rim[k],rim[i],color)
      tri('quay',[x,y,.94],rim[i],rim[k],0xf1e4c8)
    }
    box('quay',x,y-.5*s,.93,s*2.56,s*3.91,.85,0x426260)
    box('quay',x,y-.5*s,1.78,s*2.88,s*4.1,.21,0xfef0d1)
  }
  for(const [x,depth] of [[-174,31],[-83,21],[101,35],[193,22]]) {
    const tip=-114-depth
    solid(x,tip+depth/2,5.6,depth,.93,0xa27751)
    solid(x,tip,21,3.6,.97,0xbe9064)
    for(let i=2;i<depth;i++) top(x-2.8,tip+i,x+2.8,tip+i+.94,.949,i%3?0xd5a470:0xc0956a)
    for(const side of [-1,1]) {
      for(const y of [tip+1.3,tip+depth*.56,-115]) {
        solid(x+side*2.84,y,.52,.56,1.49,0x5b5244)
      }
      solid(x+side*10,tip,.68,.68,1.27,0x655441)
      launch(x+side*5.5,tip+9,side>0?.86:1,side>0?0xbf5b38:0x1f5360)
    }
  }

  // Split each strip of lawn or paving against both halves of every underlying
  // terrain cell. Adjacent patches share the same elevation at their edges.
  const [west,south,east,north]=terrain.bounds
  const sx=(east-west)/(terrain.heights[0].length-1)
  const sy=(north-south)/(terrain.heights.length-1)
  function patch(x0,y0,x1,y1,color) {
    for(let u=west;u<x1;u+=sx) for(let v=south;v<y1;v+=sy) {
      const a=Math.max(u,x0),b=Math.max(v,y0),c=Math.min(u+sx,x1),d=Math.min(v+sy,y1)
      if(c<=a || d<=b) continue
      const rect=[[a,b],[c,b],[c,d],[a,d]]
      const distance=([x,y])=>(x-u)*sy-(y-v)*sx
      for(const sign of [1,-1]) {
        const poly=[]
        for(let i=0;i<4;i++) {
          const p=rect[i],q=rect[(i+1)%4],k=sign*distance(p),l=sign*distance(q)
          if(k>=0) poly.push(p)
          if(k*l<0) poly.push([p[0]+(q[0]-p[0])*k/(k-l),p[1]+(q[1]-p[1])*k/(k-l)])
        }
        const ring=poly.map(([x,y])=>[x,y,ground(x,y)+.048])
        for(let j=2;j<ring.length;j++) tri('garden',ring[0],ring[j-1],ring[j],color)
      }
    }
  }

  // The sample uses rectangular footprints and axis-aligned roads. Test the
  // entire crown against both, with extra space for kerbs and roof overhangs.
  const obstacles=features.map(f=>{
    const road=f.geometry.type==='LineString'
    const coords=road?f.geometry.coordinates:f.geometry.coordinates[0]
    const margin=road?f.properties.width*.5+1.15:1.05
    const x=coords.map(p=>p[0]),y=coords.map(p=>p[1])
    return [Math.min(...x)-margin,Math.min(...y)-margin,Math.max(...x)+margin,Math.max(...y)+margin]
  })
  const crowns=[]
  const foliage=[0x789255,0x96aa65,0x527b59,0x609067,0x648055,0x8a9c52,0x9eaa5f]
  function tree(x,y,r) {
    if(obstacles.some(([a,b,c,d])=>Math.max(0,a-x,x-c)**2+Math.max(0,b-y,y-d)**2<r*r)) return
    if(crowns.some(([u,v,s])=>(x-u)**2+(y-v)**2<(s+r+.15)**2)) return
    crowns.push([x,y,r])
    const z=ground(x,y), h=r*(2.28+random()*.83), twist=random()*6.28
    const color=foliage[Math.floor(random()*foliage.length)]
    function ring(count,radius,height,angle) {
      return Array.from({length:count},(_,i)=>{
        const a=twist+angle+i*Math.PI*2/count
        return [x+radius*Math.cos(a),y+radius*Math.sin(a),z+height]
      })
    }
    const foot=ring(3,.17,-.13,0),trunk=ring(3,.13,h*.44,0)
    for(let i=0;i<3;i++) {
      const j=(i+1)%3
      quad('garden',foot[i],foot[j],trunk[j],trunk[i],0x75634b)
    }
    const low=ring(5,r,h*.52,0),high=ring(5,r*(.54+random()*.36),h*.84,.38)
    for(let i=0;i<5;i++) {
      const j=(i+1)%5
      tri('garden',[x,y,z+h*.28],low[j],low[i],color)
      quad('garden',low[i],low[j],high[j],high[i],color)
      tri('garden',high[i],high[j],[x+r*.12,y,z+h],color)
    }
  }

  const parks=[8,12,13,22]
  for(let i=0;i<6;i++) for(let j=0;j<4;j++) {
    const x=-180+i*72,y=-56+j*64
    if(parks.includes(i*4+j)) {
      const xs=[-26,-2,2,26],ys=[-24,-2,2,24]
      for(let a=0;a<3;a++) for(let b=0;b<3;b++) {
        const path=a===1||b===1
        patch(x+xs[a],y+ys[b],x+xs[a+1],y+ys[b+1],path?0xe4d4b4:0xadb974)
      }
      for(const u of [-1,1])for(const v of [-1,1])for(let k=0;k<6;k++){
        tree(x+u*(6+random()*16),y+v*(6+random()*14),2.3+random()*1.48)
      }
    } else {
      for(const side of [-1,1]){
        const inset=x+side*36===0?25.7:28.2
        for(const delta of [-16,0,16]) {
          tree(x+side*inset,y+delta,1.87+random()*.5)
          tree(x+delta,y+side*25.3,1.61+random()*.41)
        }
      }
    }
  }
  for(let x=-240;x<=240;x+=12) if(Math.abs(x)>24) tree(x,-100,2.21+random()*.85)
}
