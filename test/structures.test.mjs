import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {gunzipSync} from 'node:zlib'

const root=fileURLToPath(new URL('../',import.meta.url))
const cli=join(root,'city.mjs')
const district=join(root,'examples/structures.geojson')
const recipe=join(root,'examples/structures.json')
const json=file=>JSON.parse(readFileSync(file,'utf8'))

function workspace(t) {
  const dir=mkdtempSync(join(tmpdir(),'workbench-structures-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const destination=join(dir,'result')
  const output=name=>join(destination,name)
  const fixture=(name,data)=>{
    const file=join(dir,name)
    writeFileSync(file,JSON.stringify(data))
    return file
  }
  function run(status,...args) {
    const p=spawnSync(process.execPath,[cli,...args,'--out',destination,'--strict'],{cwd:dir,encoding:'utf8'})
    if(p.error)throw p.error
    assert.equal(p.status,status,p.stderr||p.stdout)
    return JSON.parse(status?p.stderr:p.stdout)
  }
  return {run,output,fixture}
}

function compareGlb(bytes,report,stage) {
  assert.equal(bytes.toString('ascii',0,4),'glTF')
  assert.equal(bytes.readUInt32LE(4),2)
  assert.equal(bytes.readUInt32LE(8),bytes.length)
  assert.equal(bytes.toString('ascii',16,20),'JSON')
  const binStart=20+bytes.readUInt32LE(12)
  assert.equal(binStart%4,0)
  const doc=JSON.parse(bytes.toString('utf8',20,binStart))
  assert.equal(doc.asset.version,'2.0')
  assert.equal(bytes.readUInt32LE(binStart+4),0x004e4942)
  const bin=bytes.subarray(binStart+8)
  assert.equal(bin.length,bytes.readUInt32LE(binStart))
  assert.deepEqual(doc.buffers,[{byteLength:bin.length}])
  const owners=doc.scenes[doc.scene].nodes.map(i=>doc.nodes[i])
  assert.deepEqual(owners.map(node=>node.name),report.replace)
  assert.equal(doc.meshes.length,report.staticMeshes)
  assert.equal(doc.meshes.length,stage.extras.meshes.length)
  const visited=new Set()
  function read(id,type,componentType,stride,target=34962) {
    const a=doc.accessors[id],view=doc.bufferViews[a.bufferView]
    assert.equal(a.type,type)
    assert.equal(a.componentType,componentType)
    assert.equal(view.target,target)
    assert.equal(view.buffer,0)
    assert.equal(view.byteOffset%4,0)
    assert.equal(view.byteLength,a.count*stride)
    assert.ok(view.byteOffset>=0&&view.byteOffset+view.byteLength<=bin.length)
    return bin.subarray(view.byteOffset,view.byteOffset+view.byteLength)
  }
  let triangles=0
  for(const [i,owner] of owners.entries()) {
    const detail=report.structures[i]
    assert.equal(owner.children.length,detail.meshes)
    let faces=0
    for(const index of owner.children) {
      const id=doc.nodes[index].mesh
      assert.ok(id>=detail.first&&id<detail.first+detail.meshes&&!visited.has(id))
      visited.add(id)
      const mesh=doc.meshes[id],preview=stage.extras.meshes[id]
      assert.equal(preview.owner,owner.name)
      assert.equal(mesh.name,preview.name)
      assert.equal(mesh.primitives.length,1)
      const p=mesh.primitives[0],attr=p.attributes
      assert.equal(p.mode,4)
      const xyz=read(attr.POSITION,'VEC3',5126,12)
      const normals=read(attr.NORMAL,'VEC3',5126,12)
      const rgba=read(attr.COLOR_0,'VEC4',5121,4)
      const indices=read(p.indices,'SCALAR',5125,4,34963)
      assert.ok(xyz.equals(Buffer.from(preview.positions,'base64')))
      assert.ok(indices.equals(Buffer.from(preview.index,'base64')))
      assert.equal(normals.length,xyz.length)
      assert.equal(indices.length%12,0)
      const n=xyz.length/12
      assert.equal(rgba.length,n*4)
      assert.equal(doc.accessors[attr.COLOR_0].normalized,true)
      const rgb=Buffer.from(preview.colours,'base64')
      for(let j=0;j<n;j++) {
        assert.equal(rgba.readUIntLE(4*j,3),rgb.readUIntLE(3*j,3))
        assert.equal(rgba[4*j+3],255)
      }
      for(let j=0;j<indices.length;j+=4)assert.ok(indices.readUInt32LE(j)<n)
      const material=doc.materials[p.material]
      assert.equal(material.pbrMetallicRoughness.metallicFactor,preview.metalness)
      assert.equal(material.pbrMetallicRoughness.roughnessFactor,preview.roughness)
      const power=material.extensions?.KHR_materials_emissive_strength?.emissiveStrength??1
      for(let j=0;j<3;j++)assert.ok(Math.abs(material.emissiveFactor[j]*power-preview.light[j]*preview.power)<1e-6)
      faces+=indices.length/12
    }
    assert.equal(faces,detail.triangles)
    triangles+=faces
  }
  assert.equal(visited.size,doc.meshes.length)
  assert.equal(triangles,report.structureTriangles)
}

test('dusk --structures renders a standalone twin tower example and verifies its indexed GLB',t=>{
  const {run,output}=workspace(t)
  const build=run(0,'dusk',district,'--structures',recipe)
  assert.equal(build.strictPass,true)
  assert.ok(build.structureTriangles>0)
  assert.deepEqual(run(0,'verify-dusk'),{...build,manifestVerified:true})
  const report=json(output('dusk.json'))
  const ids=json(recipe).items.map(item=>item.id)
  assert.deepEqual(report.replace,ids)
  assert.equal(report.structureTriangles,build.structureTriangles)
  assert.equal(report.occlusion,'generated triangles')
  assert.ok(report.plan.views.some(v=>v.occludedPixels>0))
  assert.ok(report.plan.ranking.length&&report.plan.ranking.every(r=>!ids.includes(r.id)))
  const page=readFileSync(output('dusk.html'),'utf8')
  const packed=page.match(/id="district-data">([A-Za-z0-9+/=]+)<\/script>/)
  assert.ok(packed)
  const stage=JSON.parse(gunzipSync(Buffer.from(packed[1],'base64')))
  assert.deepEqual(stage.excludeIndices.map(i=>stage.context[i][3]),ids)
  // Local east/north is mapped to world x/-z once, including the portable GLB.
  for(const [i,[east,north,height]] of [[22,18,154],[-54,30,94]].entries()) {
    const [low,high]=report.structures[i].bounds
    assert.ok(Math.abs((low[0]+high[0])*.5-east)<1e-4)
    assert.ok(Math.abs((low[2]+high[2])*.5+north)<1e-4)
    assert.equal(low[1],0)
    assert.equal(high[1],height)
  }
  const file=output('landmarks.glb'),bytes=readFileSync(file)
  compareGlb(bytes,report,stage)
  bytes[bytes.length-1]^=1
  writeFileSync(file,bytes)
  assert.match(run(1,'verify-dusk').error,/landmarks\.glb/)
})

test('unknown building ID stops the CLI before it writes a scene',t=>{
  const {run,output,fixture}=workspace(t)
  const missing=fixture('missing.json',{items:[{kind:'loft',id:'missing-tower'}]})
  assert.match(run(1,'dusk',district,'--structures',missing).error,/missing-tower/)
  assert.equal(existsSync(output('')),false)
})

test('generated structures cannot be combined with static extras or manual replacements',t=>{
  const {run,output,fixture}=workspace(t)
  const triangle=new Float32Array([0,0,0,1,0,0,0,1,0])
  const extras=fixture('extras.json',{format:1,meshes:[{
    positions:Buffer.from(triangle.buffer).toString('base64'),base:[1,1,1],light:[0,0,0],
    power:0,roughness:.5,metalness:0
  }]})
  const look=fixture('look.json',{replace:['west-tower']})
  const args=['dusk',district,'--structures',recipe]
  assert.match(run(1,...args,'--extras',extras).error,/extras/i)
  assert.match(run(1,...args,'--look',look).error,/replace/i)
  assert.equal(existsSync(output('')),false)
})
