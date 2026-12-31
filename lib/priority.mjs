// Visibility audit of opaque, two-sided geometry. No graphics context required.
const finite = Number.isFinite
const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0

function records(items, name) {
  if (!Array.isArray(items) || !items.length) throw Error('Expected a nonempty ' + name + ' array')
  const ids = new Set()
  for (const item of items) {
    if (typeof item?.id !== 'string' || !item.id.trim() || ids.has(item.id))
      throw Error(name + ' require unique nonempty string IDs')
    ids.add(item.id)
  }
}

function numericTuple(v, n) {
  if (!(Array.isArray(v) || ArrayBuffer.isView(v)) || v.length !== n) return false
  for (let i = 0; i < n; i++) if (!finite(v[i])) return false
  return true
}

function prepare({id, triangles, occluderOnly = false}) {
  if (!Array.isArray(triangles) || !triangles.length || typeof occluderOnly !== 'boolean')
    throw Error('Invalid geometry or occluderOnly for ' + id)
  const positions = new Float64Array(9 * triangles.length)
  let i = 0
  for (const face of triangles) {
    if (!Array.isArray(face) || face.length !== 3) throw Error('Invalid triangle on ' + id)
    for (const v of face) {
      if (!numericTuple(v, 3)) throw Error('Invalid vertex on ' + id)
      positions[i++] = v[0]
      positions[i++] = v[1]
      positions[i++] = v[2]
    }
  }
  return {id, positions, occluderOnly}
}

// Clip before the perspective divide, including triangles crossing the eye.
// A convex triangle gains at most one vertex per plane. Reuse the two buffers.
function clip(verts, spare, mask) {
  let count = 3, swapped = false
  for (let plane = 0; plane < 6; plane++) {
    if (!(mask & (1 << plane))) continue
    const axis = plane >> 1, sign = plane & 1 ? -1 : 1
    let j = (count - 1) * 4, n = 0
    let prev = verts[j+3] + sign * verts[j+axis]
    for (let i = 0; i < count * 4; i += 4) {
      const next = verts[i+3] + sign * verts[i+axis]
      if ((prev < 0 && next > 0) || (prev > 0 && next < 0)) {
        const s = prev / (prev - next)
        for (let k = 0; k < 4; k++) spare[n++] = verts[j+k] + s * (verts[i+k] - verts[j+k])
      }
      if (next >= 0) for (let k = 0; k < 4; k++) spare[n++] = verts[i+k]
      prev = next
      j = i
    }
    if (n < 12) return 0
    count = n / 4
    const tmp = verts
    verts = spare
    spare = tmp
    swapped = !swapped
  }
  // A negative result designates the second buffer.
  return swapped ? -count : count
}

// Evaluate at pixel centres. z/w is affine in screen coordinates even for a
// perspective camera. Both windings are valid. A sample only has one owner.
function raster(buf, idx, v, b, c) {
  const x = v[0], y = v[1], z = v[2]
  const bx = v[b], by = v[b+1], cx = v[c], cy = v[c+1]
  const x0 = Math.max(0, Math.ceil(Math.min(x,bx,cx) - .5))
  const x1 = Math.min(buf.width-1, Math.floor(Math.max(x,bx,cx) - .5))
  if (x1 < x0) return
  const y0 = Math.max(0, Math.ceil(Math.min(y,by,cy) - .5))
  const y1 = Math.min(buf.height-1, Math.floor(Math.max(y,by,cy) - .5))
  if (y1 < y0) return
  const ux = cy-y, uy = x-cx, vx = y-by, vy = bx-x
  const area = ux*vy - uy*vx
  if (Math.abs(area) < 1e-12) return
  const sign = area > 0 ? 1 : -1
  const z1 = (v[b+2]-z)/area, z2 = (v[c+2]-z)/area
  for (let row = y0; row <= y1; row++) {
    let u = ux*(x0+.5-x) + uy*(row+.5-y)
    let w = vx*(x0+.5-x) + vy*(row+.5-y)
    let pixel = row*buf.width + x0
    for (let col = x0; col <= x1; col++, pixel++, u += ux, w += vx) {
      if (sign*u < 0 || sign*w < 0 || sign*(area-u-w) < 0) continue
      const depth = z + z1*u + z2*w
      if (depth < buf.depth[pixel]) {
        buf.depth[pixel] = depth
        buf.owner[pixel] = idx
      }
    }
  }
}

function draw(buf, idx, p, m) {
  for (let t = 0; t < p.length; t += 9) {
    let v = buf.v, all = 63, any = 0
    for (let j = t, k = 0; j < t+9; j += 3, k += 4) {
      const x = p[j], y = p[j+1], z = p[j+2]
      const a = v[k]   = m[0]*x + m[4]*y + m[8]*z  + m[12]
      const b = v[k+1] = m[1]*x + m[5]*y + m[9]*z  + m[13]
      const d = v[k+2] = m[2]*x + m[6]*y + m[10]*z + m[14]
      const w = v[k+3] = m[3]*x + m[7]*y + m[11]*z + m[15]
      if (!finite(a+b+d+w)) throw Error('Projection overflow')
      const mask = (a < -w) | (a > w)<<1 | (b < -w)<<2 | (b > w)<<3 | (d < -w)<<4 | (d > w)<<5
      any |= mask
      all &= mask
    }
    if (all) continue
    let n = 3
    if (any) {
      n = clip(v, buf.spare, any)
      if (!n) continue
      if (n < 0) { n = -n; v = buf.spare }
    }
    for (let k = 0; k < n * 4; k += 4) {
      const w = v[k+3]
      if (!(w > 0)) { n = 0; break }
      v[k] = (v[k]/w + 1) * buf.width * .5
      v[k+1] = (v[k+1]/w + 1) * buf.height * .5
      v[k+2] /= w
    }
    for (let j = 2; j < n; j++) raster(buf, idx, v, (j-1)*4, j*4)
  }
}

// Give each selected row one unit where possible. Apportion the remainder
// with deterministic ties so the entire allocation stays within the cap.
function allocate(rows, field, cap, weight) {
  if (!rows.length || !cap) return cap
  const base = cap >= rows.length ? 1 : 0
  const pool = cap - base*rows.length
  const sum = rows.reduce((s, r) => s + weight(r), 0)
  let left = pool
  const fractions = rows.map(r => {
    const exact = weight(r) / sum * pool
    const n = Math.min(left, Math.floor(exact))
    left -= n
    r[field] = base + n
    return {r, frac:exact-n}
  })
  fractions.sort((a,b) => b.frac - a.frac || a.r.rank - b.r.rank)
  for (let i = 0; i < left; i++) fractions[i % rows.length].r[field]++
  return 0
}

export function planPriority(input) {
  const {objects, views, width=320, height=180, top=20, modelBudget=0, renderBudget=0} = input ?? {}
  for (const [key, n] of Object.entries({width,height,top,modelBudget,renderBudget})) {
    if (!Number.isSafeInteger(n) || n < 0) throw Error('Invalid nonnegative integer ' + key)
  }
  const size = width*height
  if (!size || size > 16777216) throw Error('Use 1 to 16777216 visibility samples per view')
  records(objects, 'objects')
  records(views, 'views')
  let totalWeight = 0
  const cameras = views.map(({id,matrix,weight=1}) => {
    if (!numericTuple(matrix,16) || !(matrix[3] || matrix[7] || matrix[11] || matrix[15]))
      throw Error('Invalid WebGL matrix for ' + id)
    if (!finite(weight) || weight < 0) throw Error('Invalid weight for ' + id)
    totalWeight += weight
    return {id,weight,matrix}
  })
  if (!totalWeight || !finite(totalWeight*size)) throw Error('Invalid total view weight')
  const meshes = objects.map(prepare).sort((a,b)=> Number(b.occluderOnly)-Number(a.occluderOnly) || byId(a,b))
  const rows = meshes.map(({id})=>({id,pixels:0,peakPixels:0,bestView:null,visibleViews:0,modelBudget:0,renderBudget:0}))
  const buf = {width,height,depth:new Float64Array(size),owner:new Int32Array(size),
    v:new Float64Array(36),spare:new Float64Array(36)}
  const hist = new Uint32Array(meshes.length)
  const summaries = []
  for (const {id,matrix,weight} of cameras) {
    buf.depth.fill(Infinity)
    buf.owner.fill(-1)
    hist.fill(0)
    for (let i=0; i<meshes.length; i++) draw(buf,i,meshes[i].positions,matrix)
    for (let i=0; i<size; i++) if (buf.owner[i]>=0) hist[buf.owner[i]]++
    let pixels = 0, occludedPixels = 0
    for (let i=0; i<meshes.length; i++) {
      const n = hist[i]
      if (!n) continue
      if (meshes[i].occluderOnly) { occludedPixels += n; continue }
      pixels += n
      if (weight === 0) continue
      const row = rows[i]
      row.pixels += n*weight
      row.visibleViews++
      if (n>row.peakPixels) { row.peakPixels = n; row.bestView = id }
    }
    summaries.push({id,weight,pixels,occludedPixels})
  }
  const ranking = rows.filter((r,i)=>!meshes[i].occluderOnly).sort((a,b)=> b.pixels-a.pixels || byId(a,b))
  const totalPixels = ranking.reduce((s,r)=>s+r.pixels,0)
  const selected = []
  let picked = 0
  for (const [i,r] of ranking.entries()) {
    r.rank = i+1
    r.share = totalPixels ? r.pixels/totalPixels : 0
    r.selected = i<top && r.pixels>0
    r.review = r.selected ? 'photo-pending' : 'deferred'
    if (r.selected) { selected.push(r); picked += r.pixels }
  }
  const unallocated = {
    modelBudget:allocate(selected,'modelBudget',modelBudget,r=>Math.sqrt(r.pixels)),
    renderBudget:allocate(selected,'renderBudget',renderBudget,r=>r.pixels)
  }
  return {width,height,top,modelBudget,renderBudget,unallocated,selectedCount:selected.length,
    topShare:totalPixels ? picked/totalPixels : 0,totalPixels,views:summaries,ranking}
}
