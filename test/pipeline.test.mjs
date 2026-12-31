import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const cli=join(root,'city.mjs')
const district=join(root,'examples','structures.geojson')
const recipe=join(root,'examples','structures.json')
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
const load=file=>JSON.parse(readFileSync(file,'utf8'))

// Run the installed entry point from an unrelated directory, exactly as an agent would.
function workspace(t){
 const cwd=mkdtempSync(join(tmpdir(),'district pipeline '))
 t.after(()=>rmSync(cwd,{recursive:true,force:true}))
 const out=join(cwd,'review')
 function run(expected,...args){
  const p=spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',timeout:30000})
  assert.ifError(p.error)
  assert.equal(p.status,expected,args.join(' ')+'\n'+p.stderr)
  if(expected===1){
   assert.equal(p.stdout,'')
   const {error}=JSON.parse(p.stderr)
   assert.ok(error)
   return error
  }
  return JSON.parse(p.stdout)
 }
 const build=(status,file,...flags)=>run(status,'pipeline',file,'--structures',recipe,'--out',out,...flags)
 const verify=(status,...flags)=>run(status,'verify-pipeline','--out',out,...flags)
 return {cwd,out,run,build,verify}
}

test('pipeline rejects invalid numbers, unknown selections and cross-command options',t=>{
 const {out,run,build}=workspace(t)
 for(const args of [
  ['spatial',district,'--clearance='],
  ['spatial',district,'--clearance=-1'],
  ['lod',district,'--structures',recipe,'--clearance','1'],
  ['spatial',district,'--lod-id','east-tower'],
  ['spatial',district,'--assume-height','8'],
  ['verify-pipeline','--lod-id','east-tower','--out',out],
 ])run(1,...args)
 for(const flags of [
  ['--clearance','NaN'],['--clearance','101'],['--clearance',' '],
  ['--lod-id','missing'],['--lod-id',' '],['--assume-height','Infinity'],
  ['--assume-height=-2'],['--assume-height','  '],['--assume-height','901']
 ]){
  build(1,district,...flags)
  assert.equal(existsSync(out),false,'Rejected option left a partial output directory')
 }
})

test('pipeline joins the exact source, model and reports and detects modified exports',t=>{
 const {out,build,verify}=workspace(t)
 const report=build(0,district,'--strict')
 assert.equal(report.strictPass,true)
 assert.equal(report.inputSha256,hash(district))
 assert.equal(report.spatial.issues,0)
 assert.equal(report.spatial.buildings,6)
 assert.deepEqual(report.selectedIDs,['east-tower','west-tower'])
 assert.equal(report.levels[0].sha256,hash(join(out,'district','landmarks.glb')))
 for(const [i,level] of report.levels.entries()){
  assert.equal(level.level,i)
  assert.equal(level.sha256,hash(join(out,'lod',level.file)))
  if(i)assert.ok(level.triangles<report.levels[i-1].triangles)
 }
 assert.equal(report.levels.length,3)
 assert.ok(Number.isFinite(report.elapsedMs)&&report.elapsedMs>=0)
 assert.ok(report.stages.length>=3&&report.stages.every(s=>Number.isFinite(s.ms)&&s.ms>=0))
 assert.deepEqual(verify(0,'--strict'),{...report,verified:true})

 for(const name of ['spatial.json','district/dusk.html','lod/'+report.levels[2].file]){
  const file=join(out,name),data=readFileSync(file)
  const changed=Buffer.from(data)
  changed[changed.length-1]^=1
  writeFileSync(file,changed)
  verify(1)
  writeFileSync(file,data)
 }
 const summary=join(out,'run.json')
 for(const change of [
  {strictPass:false},
  {selectedIDs:['another-landmark']},
  {district:{...report.district,roads:report.district.roads+1}},
  {engine:'unknown build'}
 ]){
  writeFileSync(summary,JSON.stringify({...report,...change}))
  assert.match(verify(1),/Mismatched run reports/)
 }
})

test('spatial alerts survive strict verification, assumption and single-owner selection',t=>{
 const {cwd,out,build,verify}=workspace(t)
 const input=load(district)
 const intruder=structuredClone(input.features.find(f=>f.id==='market'))
 intruder.id='unresolved'
 intruder.properties={building:'yes'}
 input.features.push(intruder)
 const source=join(cwd,'district with conflict.geojson')
 writeFileSync(source,JSON.stringify(input))
 const prior=hash(source)
 const result=build(2,source,'--strict','--lod-id','west-tower','--assume-height','9','--clearance','0')
 assert.equal(hash(source),prior)
 assert.equal(result.strictPass,false)
 assert.equal(result.district.strictPass,true)
 assert.equal(result.district.core.assumed,1)
 assert.equal(result.spatial.issues,1)
 assert.equal(result.spatial.unknownHeights,1)
 const [issue]=load(join(out,'spatial.json')).issues
 assert.deepEqual(issue.ids,['market','unresolved'])
 assert.equal(issue.code,'height-unresolved')
 assert.equal(issue.volumeM3,null)
 assert.deepEqual(result.selectedIDs,['west-tower'])
 assert.ok(result.district.structureTriangles>result.levels[0].triangles)
 assert.deepEqual(verify(2,'--strict'),{...result,verified:true})
 assert.equal(verify(0).strictPass,false)
})

test('nonempty output directories remain untouched',t=>{
 const {out,build}=workspace(t)
 mkdirSync(out)
 const saved=join(out,'spatial.json')
 writeFileSync(saved,'keep this file')
 build(1,district,'--strict')
 assert.deepEqual(readdirSync(out),['spatial.json'])
 assert.equal(readFileSync(saved,'utf8'),'keep this file')
})
