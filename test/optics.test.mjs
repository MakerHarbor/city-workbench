import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {selectProfile} from '../lib/selection.mjs'
import {stageDusk} from '../lib/dusk.mjs'
import {packStatic} from '../lib/static-mesh.mjs'
import {structureGlb} from '../lib/structure-glb.mjs'
import * as T from '../vendor/dusk-three.mjs'

const result=(a,b)=>({views:[a,b].map((meanAbsolutePx,i)=>({
 id:'camera-'+i,owner:'Tower',role:'holdout',sourceSha256:String(i).repeat(64),
 rows:[{y:8,measuredWidthPx:75,beforePx:72}],after:{meanAbsolutePx}
}))})
test('adopt a second fit only if it generalizes across the validation views',()=>{
 const control=result(6,6)
 const rejected=selectProfile(control,result(2,7))
 assert.ok(rejected.meanChangePx<0)
 assert.equal(rejected.choose,'control')
 assert.deepEqual(rejected.regressions,['camera-1'])
 assert.equal(selectProfile(control,result(5.99,5.99)).choose,'control')
 assert.equal(selectProfile(control,result(5.2,5.8)).choose,'candidate')
 assert.throws(()=>selectProfile(control,{views:[]}))
 const modified=result(5.2,5.8)
 modified.views[0].rows[0].y++
 assert.throws(()=>selectProfile(control,modified))
 assert.throws(()=>selectProfile(control,result(1,NaN)))
})
test('optical controls survive staging with safe numeric ranges',()=>{
 const data=JSON.parse(readFileSync(new URL('../examples/courtyard.geojson',import.meta.url)))
 const run=optics=>stageDusk(data,{look:{optics}})
 const valid={atmosphere:true,elevation:5,exposure:.32,bloom:.17,contact:.76,temperature:-.025}
 const {stage,report}=run(valid)
 assert.deepEqual(stage.optics,valid)
 assert.deepEqual(report.optics,valid)
 assert.ok(Math.abs(stage.sun[1]-Math.tan(5*Math.PI/180))<1e-6)
 for(const invalid of [{bloom:.6},{temperature:'warm'},{elevation:0},{exposure:Infinity},{contact:-.1},{flare:1},{atmosphere:1},{atmosphere:'true'},[]]) assert.throws(()=>run(invalid),/optical/)
})
test('glazing keeps its opacity and face setting in binary glTF',()=>{
 const mesh=new T.Mesh(new T.BoxGeometry(1,2,.05),new T.MeshStandardMaterial({opacity:.47,transparent:true}))
 const packed=packStatic(mesh)
 const buffer=structureGlb(packed)
 const mat=JSON.parse(buffer.toString('utf8',20,20+buffer.readUInt32LE(12))).materials[0]
 assert.equal(mat.alphaMode,'BLEND')
 assert.equal(mat.doubleSided,false)
 assert.equal(mat.pbrMetallicRoughness.baseColorFactor[3],.47)
 packed.meshes[0].opacity=-1
 assert.throws(()=>structureGlb(packed),/optical/)
})
