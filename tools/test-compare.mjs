import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {glb} from '../lib/glb.mjs'

const temp=mkdtempSync(join(tmpdir(),'district-compare-'))
const cli=fileURLToPath(new URL('compare.mjs',import.meta.url))
function run(args,status=0){
  const r=spawnSync(process.execPath,[cli,...args],{cwd:temp,encoding:'utf8'})
  assert.equal(r.status,status,r.stderr)
  assert(!r.stdout.includes(temp)&&!r.stderr.includes(temp))
  if(status){assert.equal(r.stdout,'');return}
  return JSON.parse(r.stdout)
}
try{
  const files=[1,2].map(n=>{
    const folder=join(temp,'v'+n)
    mkdirSync(folder)
    const file=join(folder,'tower.glb')
    const positions=Array(n).fill([10,1,5,13,6,5,10,1,-2]).flat()
    writeFileSync(file,glb({meshes:{tower:{positions,colors:positions.map(()=>.2)}}}))
    return file
  })
  const noData=run(files)
  assert.equal(noData.matches,null)
  const [a,b]=noData.models
  assert.deepEqual(a.dimensionsM,{width:3,depth:7,height:5})
  assert.equal(a.build,null);assert.equal(a.gpu,null);assert.equal(a.fits,null)
  assert.equal(b.triangles,2)
  const log=join(temp,'log.json')
  const data=routes=>writeFileSync(log,JSON.stringify({routes}))
  const args=['--build',log,'--gpu',log,'--max-bytes',String(a.bytes),...files]
  data({v1:{sha256:b.sha256,sourceTokens:35,drawCalls:1,command:[temp]},v2:{sha256:'stale',medianMs:4}})
  const result=run(args)
  assert.deepEqual(result.matches,['v1/tower.glb'])
  assert.equal(result.models[0].build,null);assert.equal(result.models[0].gpu,null)
  assert.equal(result.models[1].build.sourceTokens,35)
  assert.equal(result.models[1].build.authoringTokens,null)
  assert.equal(result.models[1].gpu.drawCalls,1)
  data({v1:{sha256:a.sha256,bytes:0},v2:{sha256:b.sha256},v3:{sha256:b.sha256}})
  assert(run(args).models.every(m=>m.build===null&&m.gpu===null))
  run([files[0]],1)
  run(['--max-bytes','1.5',...files],1)
  run(['--build',join(temp,'absent.json'),...files],1)
  run([...files,join(temp,'missing.glb')],1)
  writeFileSync(files[1],'not a model')
  run(files,1)
  console.log('Comparison passed · bounds, budget, optional records, mismatches, ambiguity, missing and invalid files')
}finally{rmSync(temp,{recursive:true,force:true})}
