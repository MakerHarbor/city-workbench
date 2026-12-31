import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {createHash} from 'node:crypto'
import {stageDusk} from '../lib/dusk.mjs'
import {viewer} from '../lib/dusk-output.mjs'
import {packStatic,checkStatic} from '../lib/static-mesh.mjs'
import * as T from '../vendor/dusk-three.mjs'
const block=()=>JSON.parse(read(new URL('../examples/focus-block.geojson',import.meta.url)))
const second=()=>JSON.parse(read(new URL('../examples/courtyard.geojson',import.meta.url)))
test('typed road bridges honor layer, non-bridges stay on the ground',()=>{
 const data=block()
 const tags=['yes','viaduct','covered','no',undefined]
 for(const [i,bridge] of tags.entries())data.features.push({
  type:'Feature',id:'span-'+i,properties:{highway:'primary',bridge,layer:2},
  geometry:{type:'LineString',coordinates:[[1,i],[7,i]]}
 })
 assert.deepEqual(stageDusk(data,{assume:12}).stage.roads.slice(-tags.length).map(r=>r[2]),[10,10,10,0,0])
})
test('standalone geo input and cost units stay independent',()=>{
 const a=stageDusk(second()),b=stageDusk(second(),{assume:9,look:{modelBudget:73,renderBudget:7}})
 assert.equal(a.report.issues.find(o=>o.id==='B03')?.reason,'unknown-height')
 assert.deepEqual(b.report.counts.core,{field:1,levels:1,assumed:1})
 assert.equal(b.stage.cameras.length,3)
 assert.equal(b.stage.priority.reduce((s,x)=>s+x.renderBudget,0),7)
 assert.equal(b.stage.priority.reduce((s,x)=>s+x.modelBudget,0),73)
 assert.deepEqual(b.stage,stageDusk(second(),{assume:9,look:{modelBudget:73,renderBudget:7}}).stage)
})
test('feet, minimum heights and invalid clearance',()=>{
 const d=block();const t=d.features[0].properties
 t.height='70 ft';t.min_height='25 ft'
 const a=stageDusk(d).stage.context[0]
 assert(Math.abs(a[0]-21.336)<1e-6&&Math.abs(a[4].min_height-7.62)<1e-6)
 t.min_height='80 ft'
 assert.throws(()=>stageDusk(d),/No valid buildings/)
})
test('explicit layer replacement requires geometry, material and stable IDs',()=>{
 const input=block(),look={replace:['target']}
 const cube=new T.Mesh(new T.BoxGeometry(10,20,12),new T.MeshStandardMaterial())
 cube.position.set(100,10,0)
 const extras=packStatic(cube)
 assert.throws(()=>stageDusk(input,{look}),/require/)
 assert.throws(()=>stageDusk(input,{extras,look:{replace:['absent']}}),/does not match/)
 const result=stageDusk(input,{extras,look})
 assert.equal(result.stage.priority.length,0)
 assert.deepEqual(result.stage.excludeIndices,[0])
 assert.equal(result.report.staticMeshes,1)
 assert.throws(()=>checkStatic({format:1,meshes:[{}]}),/material/)
 extras.meshes[0].index=Buffer.from(Uint32Array.of(0,2,2222222).buffer).toString('base64')
 assert.throws(()=>checkStatic(extras),/outside/)
})
test('foreground and shore share local axes and water holes survive triangulation',()=>{
 const input=block()
 input.origin=[12,25]
 const poly=[[[0,0],[20,0],[20,40],[0,40],[0,0]],[[5,5],[7,5],[7,7],[5,7],[5,5]]]
 const land={origin:[12,25],coordinates:'local-m',features:[{properties:{kind:'sea'},geometry:{type:'Polygon',coordinates:poly}}]}
 const {stage}=stageDusk(input,{land})
 assert.equal(stage.water[0][1].length,8)
 land.origin=[10,20]
 assert.throws(()=>stageDusk(input,{land}),/origins/)
 assert.throws(()=>stageDusk(input,{relief:{}}),/relief/)
})
test('bundle preserves the Three license and checks the stock HDR before sharing',()=>{
 const asset=read(new URL('../assets/dusk.hdr',import.meta.url)),notes=read(new URL('../docs/third-party.md',import.meta.url),'utf8')
 assert(notes.includes(createHash('sha256').update(asset).digest('hex')))
 const license=read(new URL('../vendor/THREE-LICENSE.txt',import.meta.url),'utf8').trim()
 const opts={title:'A < B',credit:'Creator',creditUrl:'https://example.org/terms'}
 const {stage}=stageDusk(block(),{look:opts})
 const page=viewer(stage,opts)
 assert(page.includes(license)&&page.includes(opts.creditUrl)&&page.includes('A &lt; B'))
 assert.throws(()=>viewer(stage,{creditUrl:'not a link'}),/HTTPS/)
})
