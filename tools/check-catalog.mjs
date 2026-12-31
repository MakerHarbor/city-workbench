// node tools/check-catalog.mjs <glb-directory> <catalog.json>
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {model} from '../lib/scene.mjs'
import {demo} from '../lib/example.mjs'
import {glb} from '../lib/glb.mjs'
import {importGlb} from '../lib/landmark.mjs'
const [, , directory, catalog] = process.argv
if (!directory || !catalog) throw Error('Usage: node tools/check-catalog.mjs <glb-directory> <catalog.json>')
const {records} = JSON.parse(readFileSync(catalog, 'utf8'))
assert(Array.isArray(records) && records.length, 'Expected a nonempty records array')
for(const r of records){
 assert(typeof r.file === 'string' && /^[^/\\:]+[.]glb$/i.test(r.file), 'Expected a GLB filename')
 const bytes=readFileSync(join(directory,r.file))
 const sha256=createHash('sha256').update(bytes).digest('hex')
 assert.equal(sha256,r.sha256,'Different file version: '+r.file)
 const {city,report}=model(demo(),{example:true,landmark:{coords:[36,-56,5],bytes,importGlb,sha256}})
 const out=glb(city)
 assert.equal(report.asset.triangles,r.triangles)
 assert.equal(out.length,r.outputBytes)
 console.log('OK',r.file,r.triangles)
}
