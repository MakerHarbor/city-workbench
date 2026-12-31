import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as T from '../vendor/dusk-three.mjs'
import {structureLight} from '../renderer/structure-light.mjs'
import {dome} from '../renderer/dusk-light.mjs'
import {lensPass} from '../renderer/lens.mjs'

const sun=[-.9,.095,.3]
function shaders(atmosphere) {
  const group=new T.Group(),low=new T.CubeTexture(),high=new T.CubeTexture()
  const meshes=['vision-glass','lantern-glass','folded-column-face','spandrel','occupied-dim','curtain wall','roof panels','aluminium'].map((name,i)=>{
    group.add(new T.Mesh(new T.BoxGeometry(1,15,1),new T.MeshStandardMaterial()))
    return {name,owner:i>=5?'shell':'tower',family:i>=5?'shell':'loft',frame:i===2||i===7,
      detail:'architectural',opacity:i===0?.47:undefined}
  })
  const stage={optics:{atmosphere},probe:[16,-42,109],sun,extras:{meshes}}
  const phase=structureLight({T,group,low,high,stage,large:false})
  const shader=group.children.map(({material})=>{
    const {vertexShader,fragmentShader}=T.ShaderLib.standard
    const s={uniforms:{},vertexShader,fragmentShader}
    material.onBeforeCompile(s)
    assert.equal(s.uniforms.cwLow.value,low)
    assert.equal(s.uniforms.cwHigh.value,high)
    assert.match(s.vertexShader,/cwAt=\(modelMatrix/)
    assert.equal((s.fragmentShader.match(/#include <colorspace_fragment>/g)??[]).length,1)
    assert.doesNotMatch(s.fragmentShader,/undefined|NaN|\$\{/)
    return {...s,key:material.customProgramCacheKey()}
  })
  return {shader,phase}
}

test('coated glass uses the actual two probe origins and keeps reveal channels isolated',()=>{
  const {shader,phase}=shaders(true)
  const [clear,crown,rib,trim,interior,shell,roof,edge]=shader
  assert.deepEqual(clear.uniforms.cwProbe.value.toArray(),[16,-42,109])
  assert.ok(Math.abs(clear.uniforms.cwSun.value.length()-1)<1e-6)
  for(const {fragmentShader:s} of [clear,crown,shell]) {
    assert.match(s,/cwEnvironment\(cwRef/)
    assert.match(s,/\.17\*H/)
    assert.match(s,/\.84\*H/)
    assert.ok(s.indexOf('cwMist')<s.indexOf('#include <colorspace_fragment>'))
    assert.equal((s.match(/textureCube\(/g)??[]).length,2)
  }
  assert.match(clear.fragmentShader,/diffuseColor\.a=clamp/)
  assert.doesNotMatch(crown.fragmentShader,/diffuseColor\.a=clamp/)
  assert.match(rib.fragmentShader,/cwGlint/)
  assert.doesNotMatch(interior.fragmentShader,/cwEnvironment|cwGlint/)
  assert.notEqual(trim.key,interior.key)
  assert.match(shell.fragmentShader,/cwRoof/)
  for(const s of [roof,edge])assert.match(s.fragmentShader,/outgoingLight=cwSilver/)
  for(const s of [clear,crown,rib])assert.doesNotMatch(s.fragmentShader,/cwSilver/)
  assert.notEqual(shell.key,roof.key)
  phase.set(.25,'shell')
  assert.equal(clear.uniforms.cwPhase.value,1)
  assert.equal(shell.uniforms.cwPhase.value,.25)
  assert.throws(()=>phase.set(.5,'absent'))
  const regular=shaders(false).shader[0]
  assert.notEqual(regular.key,clear.key)
  assert.doesNotMatch(regular.fragmentShader,/cwEnvironment|cwMist/)
  assert.deepEqual(regular.fragmentShader,shaders(undefined).shader[0].fragmentShader)
})

test('the atmospheric dome has a single solar disk, aligned to the scene key',()=>{
  const bytes=readFileSync(new URL('../assets/dusk.hdr',import.meta.url))
  const make=atmosphere=>{
    const scene=new T.Scene(),stage={optics:{atmosphere}}
    const direction=new T.Vector3(...sun).normalize()
    dome({T,scene,stage,sun:direction},T.HDRLoader,bytes)
    const m=scene.children[0].material
    assert.equal(m.uniforms.light.value,direction)
    assert.ok(m.uniforms.lightDome.value.isDataTexture)
    assert.equal((m.fragmentShader.match(/void main\(/g)??[]).length,1)
    assert.equal((m.fragmentShader.match(/#include <colorspace_fragment>/g)??[]).length,1)
    return m.fragmentShader
  }
  assert.match(make(true),/fwidth\(theta\)/)
  assert.doesNotMatch(make(true),/float wedge=/)
  assert.doesNotMatch(make(false),/float disc=/)
})

test('the optional split tone stays in the existing full screen pass',()=>{
  function run(atmosphere) {
    const calls=[],scene=new T.Scene(),cam=new T.PerspectiveCamera(40,1,.7,32000)
    const renderer={capabilities:{maxSamples:4},info:{render:{calls:1,triangles:2}},
      getDrawingBufferSize:v=>v.set(320,180),setRenderTarget:()=>{},render:s=>calls.push(s)}
    lensPass({T,scene,renderer,cam,stage:{optics:{atmosphere}},large:false})()
    assert.equal(calls.length,2)
    assert.equal(calls[0],scene)
    const m=calls[1].children[0].material
    assert.deepEqual(m.uniforms.pixel.value.toArray(),[1/320,1/180])
    return m.fragmentShader
  }
  assert.match(run(true),/float keyLevel/)
  assert.doesNotMatch(run(false),/float keyLevel/)
})
