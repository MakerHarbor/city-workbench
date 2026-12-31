// Compare authored metric geometry in the default scene, without fitting or centring.
import {parseArgs} from 'node:util'
import {createHash} from 'node:crypto'
import {readFileSync,statSync} from 'node:fs'
import {basename,dirname,resolve} from 'node:path'
import {importGlb} from '../lib/landmark.mjs'

const usage='node tools/compare.mjs [--max-bytes N] [--build metrics.json] [--gpu gpu.json] a.glb b.glb ...'
const number=v=>Number.isFinite(v)&&v>=0?v:null
function read(file){
  const stat=statSync(file)
  if(!stat.isFile()||stat.size>64*1024**2)throw Error('Expected a regular file up to 64 MiB')
  return readFileSync(file)
}
function records(path){
  if(path===undefined)return []
  const {routes}=JSON.parse(read(path).toString('utf8'))
  if(!routes||typeof routes!=='object'||Array.isArray(routes))throw Error('Expected a routes object')
  return Object.values(routes)
}
function compare(){
  const {values,positionals}=parseArgs({allowPositionals:true,options:{
    'max-bytes':{type:'string'},build:{type:'string'},gpu:{type:'string'}
  }})
  const budget=values['max-bytes'], maxBytes=budget===undefined?null:Number(budget)
  if(positionals.length<2||budget!==undefined&&(!/^\d+$/.test(budget)||!Number.isSafeInteger(maxBytes)))throw Error(usage)
  const builds=records(values.build),frames=records(values.gpu)
  const models=positionals.map(path=>{
    const file=[basename(dirname(resolve(path))),basename(path)].filter(Boolean).join('/')
    const data=read(path),bytes=data.length,sha256=createHash('sha256').update(data).digest('hex')
    const lo=[Infinity,Infinity,Infinity],hi=lo.map(v=>-v)
    const {triangles,warnings}=importGlb(data,{
      tri(_,a,b,c){
        for(let i=0;i<3;i++){
          lo[i]=Math.min(lo[i],a[i],b[i],c[i])
          hi[i]=Math.max(hi[i],a[i],b[i],c[i])
        }
      }
    },{x:0,y:0,z:0,preserveOrigin:true})
    const [width,depth,height]=hi.map((v,i)=>v-lo[i])
    function match(rows){
      const found=rows.filter(r=>r?.sha256===sha256)
      if(found.length!==1)return null
      const [r]=found
      if(r.bytes!=null&&r.bytes!==bytes||r.triangles!=null&&r.triangles!==triangles)return null
      return r
    }
    const b=match(builds),g=match(frames)
    return {file,sha256,bytes,triangles,dimensionsM:{width,depth,height},warnings,
      build:b?{medianMs:number(b.medianMs),sourceTokens:number(b.sourceTokens),
        generatedPipeTokens:number(b.generatedPipeTokens),authoringTokens:number(b.authoringTokens)}:null,
      gpu:g?{drawCalls:number(g.drawCalls),medianMs:number(g.medianMs),p95Ms:number(g.p95Ms)}:null,
      fits:maxBytes===null?null:bytes<=maxBytes}
  })
  return {models,maxBytes,matches:maxBytes===null?null:models.filter(m=>m.fits).map(m=>m.file)}
}
try{console.log(JSON.stringify(compare(),null,2))}
catch(e){
  const reason=e.message.startsWith('Landmark GLB:')?e.message:e.code==='ENOENT'?'Input missing':usage
  console.error(JSON.stringify({error:reason}))
  process.exitCode=1
}
