import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {glb} from '../lib/glb.mjs'

// Inspect a binary independently of the writer and optionally load via Three.js.
function inspect(bytes) {
  assert.ok(Buffer.isBuffer(bytes))
  assert.equal(bytes.toString('ascii',0,4), 'glTF')
  assert.equal(bytes.readUInt32LE(4), 2)
  assert.equal(bytes.readUInt32LE(8), bytes.length)
  const jsonBytes = bytes.readUInt32LE(12)
  assert.equal(jsonBytes%4,0)
  assert.equal(bytes.toString('ascii',16,20),'JSON')
  const p = 20 + jsonBytes
  const text = bytes.toString('utf8',20,p)
  assert.match(text,/\} {0,3}$/)
  const doc = JSON.parse(text)
  assert.equal(doc.asset.version,'2.0')
  if (!doc.buffers) {
    assert.equal(p,bytes.length)
    return {doc}
  }
  assert.equal(bytes.readUInt32LE(p+4),0x004e4942)
  const bin = bytes.subarray(p+8)
  assert.equal(bytes.readUInt32LE(p),bin.length)
  assert.equal(bin.length%4,0)
  assert.equal(doc.buffers[0].byteLength,bin.length)
  assert.equal(doc.buffers[0].uri,undefined)
  const read = (layer, attr, i) => {
    const primitive = doc.meshes[layer].primitives[0]
    assert.equal(primitive.mode,4)
    const a = doc.accessors[primitive.attributes[attr]]
    assert.equal(a.type,'VEC3')
    const b = doc.bufferViews[a.bufferView]
    const off = b.byteOffset + a.byteOffset + i*b.byteStride
    assert.equal(off%4,0)
    assert.ok(i<a.count && b.byteOffset+b.byteLength<=bin.length)
    if (a.componentType===5126) return [0,4,8].map(k=>bin.readFloatLE(off+k))
    assert.equal(a.componentType,5123)
    assert.equal(a.normalized,true)
    return [0,2,4].map(k=>bin.readUInt16LE(off+k)/65535)
  }
  return {doc,read}
}

const front = [0,6,-2.6, 2,6,-2.6, 2,6,-5]
const back = [0,6,-2.6, 2,6,-5, 2,6,-2.6]
const fixture = {title:'Δ · 01', meshes:{
  roads:{positions:[], colors:[]},
  buildings:{positions:[...front,...back], colors:Array(6).fill([.5,.025,1]).flat()},
  details:{positions:new Float32Array([0,1,1,0,2,1,0,2,2]), colors:new Float32Array(9)}
}}
const before = structuredClone(fixture)
const bytes = glb(fixture)
assert.deepEqual(glb(fixture),bytes)
assert.deepEqual(fixture,before)
const {doc,read} = inspect(bytes)
assert.equal(doc.scenes[doc.scene].name,fixture.title)
assert.deepEqual(doc.nodes.map(n=>n.name),['buildings','details'])
assert.deepEqual(doc.scenes[0].nodes,[0,1])
assert.equal(doc.materials[0].doubleSided,true)
assert.equal(doc.materials[0].pbrMetallicRoughness.metallicFactor,0)
assert.deepEqual(doc.accessors[0].min,[0,6,-5])
assert.deepEqual(doc.accessors[0].max,[2,6,Math.fround(-2.6)])
assert.deepEqual(read(0,'POSITION',4),[2,6,-5])
assert.deepEqual(read(1,'POSITION',2),[0,2,2])
const approx = (v,t) => assert.ok(Math.abs(v-t)<.000009,[v,t].join(' vs '))
for (let i=0; i<6; i++) {
  const n=read(0,'NORMAL',i)
  approx(Math.hypot(...n),1)
  approx(n[1],i<3?1:-1)
  const [r,g,b]=read(0,'COLOR_0',i)
  approx(r,.21404114)
  approx(g,.00193498)
  approx(b,1)
}
approx(read(1,'NORMAL',0)[0],1)
assert.equal(inspect(glb({meshes:{a:{positions:[]}}})).doc.buffers,undefined)
const invalid = (p,c) => glb({meshes:{a:{positions:p,colors:c}}})
const zeros = Array(9).fill(0)
assert.throws(()=>glb({}),/dictionary/)
assert.throws(()=>invalid([1,2,3],zeros),/triangle/)
assert.throws(()=>invalid(front,[]),/colors/)
for (const bad of [NaN,Infinity,-Infinity,1e50,'2']) {
  assert.throws(()=>invalid([...front.slice(1),bad],zeros),/position/)
}
for (const bad of [NaN,Infinity,-.1,1.01,'0']) {
  assert.throws(()=>invalid(front,[bad,...zeros.slice(1)]),/sRGB/)
}
console.log('GLB structure, axes, winding, colors, invalid inputs and deterministic output passed')
if (process.argv[2]) {
  const {GLTFLoader} = await import(pathToFileURL(process.argv[2]))
  const {scene} = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset+bytes.byteLength),'')
  assert.equal(scene.children.length,2)
  const {geometry,material}=scene.children[0]
  assert.equal(geometry.attributes.position.count,6)
  assert.equal(geometry.attributes.position.getZ(4),-5)
  approx(geometry.attributes.color.getX(2),.21404114)
  approx(geometry.attributes.normal.getY(3),-1)
  assert.equal(material.vertexColors,true)
  assert.equal(material.side,2)
  console.log('Three.js GLTFLoader round trip passed')
}
