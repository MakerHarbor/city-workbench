// Offline glTF 2.0. Coordinates are already metres, Y up, north towards -Z.
// Interleave position (12 bytes), flat normal (12), linear RGB (6) and 2 pad bytes.
const STRIDE = 32
const array = a => Array.isArray(a) || (ArrayBuffer.isView(a) && !(a instanceof DataView))

function linear16(s) {
  return Math.round(65535 * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4))
}

function encode(out, offset, p, c) {
  for (let i = 0; i < p.length; i += 9) {
    // Compute normals on the actual float32 positions saved in the file.
    const x = Math.fround(p[i]), y = Math.fround(p[i+1]), z = Math.fround(p[i+2])
    const ax = Math.fround(p[i+3])-x, ay = Math.fround(p[i+4])-y, az = Math.fround(p[i+5])-z
    const bx = Math.fround(p[i+6])-x, by = Math.fround(p[i+7])-y, bz = Math.fround(p[i+8])-z
    const nx = ay*bz-az*by, ny = az*bx-ax*bz, nz = ax*by-ay*bx
    const len = Math.hypot(nx, ny, nz)
    for (let v = i; v < i+9; v += 3, offset += STRIDE) {
      out.writeFloatLE(len ? nx/len : 0, offset+12)
      out.writeFloatLE(len ? ny/len : 1, offset+16)
      out.writeFloatLE(len ? nz/len : 0, offset+20)
      for (let k = 0; k < 3; k++) {
        out.writeFloatLE(p[v+k], offset+4*k)
        out.writeUInt16LE(linear16(c[v+k]), offset+24+2*k)
      }
    }
  }
}

/** Convert non-indexed triangle layers to a self-contained GLB Buffer. */
export function glb(city) {
  if (!city?.meshes || typeof city.meshes !== 'object' || Array.isArray(city.meshes))
    throw new TypeError('Expected a dictionary of mesh layers')
  const scene = {}
  if (typeof city.title === 'string' && city.title) scene.name = city.title
  const doc = {asset:{version:'2.0', generator:'City Workbench'}, scene:0, scenes:[scene]}
  const layers = [], nodes = [], meshes = [], bufferViews = [], accessors = []
  let bin = 0
  for (const [name, layer] of Object.entries(city.meshes)) {
    const p = layer?.positions, c = layer?.colors
    if (!array(p) || p.length % 9) throw new TypeError(name + ': expected triangle positions')
    if (!p.length && c == null) continue
    if (!array(c) || c.length !== p.length) throw new TypeError(name + ': missing or mismatched colors')
    if (!p.length) continue
    const count = p.length / 3, byteLength = count * STRIDE
    if (bin + byteLength > 0xffffffff) throw new RangeError('GLB larger than 4 GiB')
    const min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity]
    for (let j = 0; j < p.length; j++) {
      if (!Number.isFinite(p[j]) || !Number.isFinite(Math.fround(p[j])))
        throw new RangeError(name + ': invalid position at ' + j)
      if (!Number.isFinite(c[j]) || c[j] < 0 || c[j] > 1)
        throw new RangeError(name + ': expected sRGB in [0,1] at ' + j)
      const k = j % 3, value = Math.fround(p[j])
      min[k] = Math.min(min[k], value)
      max[k] = Math.max(max[k], value)
    }
    const index = layers.length, first = accessors.length
    const base = {bufferView:index, componentType:5126, count, type:'VEC3'}
    accessors.push({...base,byteOffset:0,min,max}, {...base,byteOffset:12},
      {...base,byteOffset:24,componentType:5123,normalized:true})
    bufferViews.push({buffer:0,byteOffset:bin,byteLength,byteStride:STRIDE,target:34962})
    const attributes = {POSITION:first,NORMAL:first+1,COLOR_0:first+2}
    meshes.push({name,primitives:[{attributes,material:0,mode:4}]})
    nodes.push({name,mesh:index})
    layers.push({p,c,start:bin})
    bin += byteLength
  }
  if (bin) {
    scene.nodes = nodes.map((_,i) => i)
    const materials = [{doubleSided:true,pbrMetallicRoughness:{metallicFactor:0,roughnessFactor:0.84}}]
    Object.assign(doc, {nodes, meshes, materials, accessors, bufferViews, buffers:[{byteLength:bin}]})
  }
  const json = Buffer.from(JSON.stringify(doc))
  const padded = Math.ceil(json.length / 4) * 4
  const end = 20 + padded, size = end + (bin ? 8 + bin : 0)
  if (size > 0xffffffff) throw new RangeError('GLB larger than 4 GiB')
  const out = Buffer.alloc(size)
  out.write('glTF',0)
  out.writeUInt32LE(2,4)
  out.writeUInt32LE(size,8)
  out.writeUInt32LE(padded,12)
  out.write('JSON',16)
  json.copy(out,20)
  out.fill(0x20,20+json.length,end)
  if (bin) {
    out.writeUInt32LE(bin,end)
    out.write('BIN\0',end+4)
    for (const {p,c,start} of layers) encode(out,end+8+start,p,c)
  }
  return out
}
