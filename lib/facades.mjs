// Metric accents for visualization. No inferred floor count is written to source data.
// Only the host outline is available here. Neighbouring party walls are not detected.
const glass = [0x536970,0x4e666b,0x61797c,0x5c7175,0x465961,0x73888a]
const curtain = [0x55767e,0x66878d,0x739195,0x607f86,0x59747c]
const frames = {rust:0xb7785c,clay:0xcb9273,cream:0xe8dec9,sand:0xdcc29c,
                chalk:0xeeeae0,teal:0x98aba6,tower:0xa6b8b4}
const layer = 'details'

export function facade({quad,box},{ring,base,top,style,seed=0,flat,hasHoles=false,limit=null}) {
  const height = top-base
  if (flat || !(height >= 2.45) || ring.length<3) return
  const tower = style==='tower' || height>32
  const frame = tower ? frames.tower : Object.hasOwn(frames,style) ? frames[style] : 0xd7c7ad
  const floors = Math.max(1,Math.round(height/(tower ? 3.78 : 3.36)))
  const pitch = height/floors
  // Reverse clockwise outlines before constructing the outward (right) normal.
  let area = 0
  for (let i=0;i<ring.length;i++) {
    const [x,y] = ring[i], [X,Y] = ring[(i+1)%ring.length]
    area += x*Y-X*y
  }
  if (Math.abs(area)<4) return
  const points = area<0 ? ring.slice().reverse() : ring
  const edges = points.map(([x,y],i)=>{
    const [X,Y] = points[(i+1)%points.length], L = Math.hypot(X-x,Y-y)
    return {x,y,L,u:L?(X-x)/L:0,v:L?(Y-y)/L:0}
  })
  // Three thin overlapping quads form the fascia, underside and rain lip.
  // Reserve a complete budget per elevation, keeping the longest walls first.
  const faces = edges.filter(e=>e.L>=2.6).sort((a,b)=>b.L-a.L).slice(0,limit===null?12:Math.min(12,Math.floor(limit/16)))
  if (!faces.length) return
  const allowance = Math.floor((limit===null?176:Math.max(8,Math.floor(limit/2)))/faces.length)
  for (const {x,y,L,u,v} of faces) {
    const p=(s,z,d)=>[x+u*s+v*d,y+v*s-u*d,z]
    const panel=(a,b,z,Z,d,col)=>quad(layer,p(a,z,d),p(b,z,d),p(b,Z,d),p(a,Z,d),col)
    const ledge=(z,d,col)=>quad(layer,p(0,z,d),p(L,z,d),p(L,z,0),p(0,z,0),col)
    const lip=tower ? .1 : .14
    panel(0,L,top-.24,top,lip,tower?0xb9c5c0:0xe5dfd1)
    ledge(top,lip,0xf3eee2)
    ledge(top-.24,lip,0x817e74)

    const n = (seed + Math.round((u+1)*61+(v+1)*37))>>>0
    const margin = Math.min(.16*L,tower ? .46 : .74)
    const width = L-2*margin
    const sill = base+.38
    const head = top-.46
    const budget = allowance-3
    if (tower) {
      // Vertical glass bays with one spandrel per floor. Limit sampling on
      // very tall buildings to whole floor multiples so the rows stay aligned.
      const bays = Math.min(12,Math.max(1,Math.round(width/2.75)),Math.floor(budget*.55))
      const step = width/bays
      for (let i=0;i<bays;i++) {
        const s=margin+i*step
        panel(s+.076,s+step-.076,sill,head,.034,curtain[(n+3*i+Math.floor(i/3))%curtain.length])
      }
      const stride=Math.max(1,Math.ceil((floors-1)/(budget-bays)))
      for (let i=1;i<floors;i+=stride) {
        const z=base+pitch*i
        panel(margin,L-margin,z-.23,z+.16,.063,i%5===0?frame:0x83999a)
      }
    } else {
      const rows = Math.min(floors,Math.floor(budget/2))
      const bays = Math.min(10,Math.max(1,Math.round(width/(2.85+.24*(seed%4)))))
      const step = width/bays
      // Masonry elevations use punched openings, lighter blocks use ribbons.
      const punched = (style==='rust'||style==='clay'||seed%3===0) && rows*bays<=budget
      for (let i=0;i<rows;i++) {
        const z=base+pitch*Math.floor(i*floors/rows)
        const low=z+pitch*(i===0 ? .13 : .24)
        const high=z+pitch*.79
        if (punched) {
          for (let j=0;j<bays;j++) {
            const s=margin+step*j, pad=step*(i===0 ? .095 : .17)
            panel(s+pad,s+step-pad,low,high,.033,glass[(n+3*j+i)%glass.length])
          }
        } else {
          panel(margin,L-margin,low,high,.033,glass[(n+2*i)%glass.length])
        }
      }
      if (!punched) {
        for (let j=1;j<bays && j<=budget-rows;j++) {
          const s=margin+step*j, pad=j%3===0 ? .235 : .105
          panel(s-pad,s+pad,sill,head,.057,frame)
        }
      }
    }
  }

  // Keep plant entirely on unambiguous rectangular slabs. No raised occupied mass.
  if (!box || hasHoles || edges.length!==4 || (!tower && seed%3!==0)) return
  if (!edges.every(e=>e.L>=8 && Math.min(Math.abs(e.u),Math.abs(e.v))<1e-7)) return
  const xs=ring.map(p=>p[0]), ys=ring.map(p=>p[1])
  if (new Set(xs).size!==2 || new Set(ys).size!==2) return
  const X=(Math.min(...xs)+Math.max(...xs))/2
  const Y=(Math.min(...ys)+Math.max(...ys))/2
  const w=tower?4.4:2.5, d=tower?2.65:1.65, h=tower ? .84 : .59
  box(layer,X,Y,top,w,d,h,0xb9bdb5)
  box(layer,X,Y,top+h,w-.38,d-.38,.09,0x7f908c)
}
