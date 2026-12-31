// Exercise the CLI as a user, with no browser or package installation.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {model} from '../lib/scene.mjs'
const root=fileURLToPath(new URL('..',import.meta.url))
const test=mkdtempSync(join(tmpdir(),'city-workbench-'))
const target=join(test,'out')
function run(args,code=0){
 const r=spawnSync(process.execPath,['city.mjs',...args,'--out',target],{cwd:root,encoding:'utf8'})
 assert.equal(r.status,code,r.stderr+r.stdout)
 return JSON.parse(code===1?r.stderr:r.stdout)
}
const report=()=>JSON.parse(readFileSync(join(target,'report.json')))
const input=JSON.parse(readFileSync(join(root,'examples/courtyard.geojson')))
try{
 const trial=run(['build','examples/courtyard.geojson','--strict'],2)
 assert.equal(trial.stats.unknown,1)
 assert.deepEqual(report().issues,[{id:'B03',reason:'height-unknown'}])
 assert.equal(report().objects[1].height,12.8)
 assert.ok(Math.abs(report().objects[0].area-1390)<2,'courtyard hole left open')
 assert.ok(run(['verify','--strict'],2).verified)
 // Simulate new evidence by changing only the synthetic copy in our test directory.
 input.features[2].properties['building:levels']=2
 const revised=join(test,'reviewed.geojson')
 writeFileSync(revised,JSON.stringify(input))
 const r=run(['build',revised,'--strict'])
 assert.equal(r.stats.known,1)
 assert.equal(r.stats.estimated,2)
 assert.equal(report().objects[2].source,'levels')
 assert.ok(run(['verify','--strict']).verified)
 const assumed=run(['build','examples/courtyard.geojson','--assume-height','7.1'])
 assert.equal(assumed.stats.estimated,2)
 assert.equal(report().objects[2].source,'assumed')
 input.features.push(input.features[0],{...input.features[1],id:'bad',geometry:{type:'Polygon',coordinates:[[[1,2],[2,4],[1,8]]]}})
 const review=model(input).report
 assert.deepEqual(review.issues.map(d=>d.reason),['duplicate-id','invalid-or-open-coordinates'])
 assert.equal(review.skipped,2)
 const d=run(['demo','--strict'])
 assert.equal(d.stats.buildings,90)
 const m=()=>readFileSync(join(target,'manifest.json'),'utf8')
 const first=m()
 run(['demo','--strict'])
 assert.equal(m(),first)
 run(['verify','--strict'])
 if(process.argv.includes('--landmark')){
   run(['demo','--landmark','examples/arch.glb','--place','36,-56,17'])
   assert.ok(report().asset.triangles>0)
   assert.equal(report().asset.width,17)
   run(['verify'])
   run(['demo','--landmark','examples/arch.glb','--place','500,200,44'],1)
 }
 writeFileSync(join(target,'city.glb'),'tampered')
 assert.match(run(['verify'],1).error,/Stale/)
 console.log('OK · courtyard, missing → reviewed, assumption, duplicates, open ring, deterministic build, GLB readback, stale artifact')
}finally{rmSync(test,{recursive:true,force:true})}
