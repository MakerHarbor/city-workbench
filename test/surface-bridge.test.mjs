import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import {compareRGBA} from '../lib/surface-bridge.mjs'
import {compareSurfaces} from '../lib/view-order.mjs'

const python=['python','python3','py'].find(name=>{
  const probe=childProcess.spawnSync(name,['-I','-B','-c','import sys; sys.exit(sys.version_info < (3,8))'],
    {stdio:'ignore',shell:false,windowsHide:true,timeout:8000})
  return !probe.error&&probe.status===0
})
const real=python?{}:{skip:'No usable local Python 3.8+ interpreter for the pipe integration'}
const missing=fileURLToPath(new URL('./PRIVATE_MISSING_INTERPRETER',import.meta.url))
const pixel=Buffer.from([0,13,26,255])

test('dimensions, buffers, opacity, executable and flags are checked before spawning',t=>{
  const spawn=t.mock.method(childProcess,'spawnSync',()=>{throw Error('unexpected spawn')})
  const opts={width:1,height:1}
  for(const invalid of [
    {width:0},{height:-1},{width:1.5},{height:'1'},{width:NaN},{height:Infinity},
    {width:16385},{width:4096,height:4097},{width:Number.MAX_SAFE_INTEGER}
  ])assert.throws(()=>compareRGBA(pixel,pixel,{...opts,...invalid}),RangeError)
  for(const invalid of [
    {cameraVerified:1},{exposureVerified:'true'},{python:42},{python:'  '},{python:'-c'},{python:'foo\0bar'}
  ])assert.throws(()=>compareRGBA(pixel,pixel,{...opts,...invalid}),TypeError)
  for(const invalid of [new Uint8Array(pixel),Buffer.alloc(3),Buffer.alloc(5),null])
    assert.throws(()=>compareRGBA(pixel,invalid,opts),/RGBA Buffers/)
  for(const pair of [[pixel,Buffer.alloc(4)],[Buffer.from([0,1,2,254]),pixel]])
    assert.throws(()=>compareRGBA(...pair,opts),/opaque/)
  assert.equal(spawn.mock.callCount(),0)
})

test('missing Python is an explicit error and includes no executable path',()=>{
  assert.throws(()=>compareRGBA(pixel,pixel,{width:1,height:1,python:missing}),error=>{
    assert.equal(error.code,'ERR_SURFACE_PYTHON')
    assert.match(error.message,/Python 3\.8/)
    assert.doesNotMatch(String(error.stack)+JSON.stringify(error),/PRIVATE|\.mjs|Traceback/)
    return true
  })
})

test('binary pipe has a bounded response and rejects child failures and partial reports',t=>{
  const privateText='Traceback PRIVATE'
  let response
  const spawn=t.mock.method(childProcess,'spawnSync',()=>response)
  for(const [code,result] of [
    ['ERR_SURFACE_TIMEOUT',{error:{code:'ETIMEDOUT'},status:null}],
    ['ERR_SURFACE_COMPARE',{status:1}],
    ['ERR_SURFACE_COMPARE',{error:{code:'ENOBUFS'},status:0}],
    ['ERR_SURFACE_REPORT',{status:0,stdout:Buffer.from(privateText)}],
    ['ERR_SURFACE_REPORT',{status:0,stdout:Buffer.from('{"ssim":1,"skipped":true}')}]
  ]){
    response={stderr:Buffer.from(privateText),...result}
    assert.throws(()=>compareRGBA(pixel,pixel,{width:1,height:1,python:'Python With Spaces'}),error=>{
      assert.equal(error.code,code)
      assert.doesNotMatch(String(error.stack)+error.message+JSON.stringify(error),/Traceback|PRIVATE|\.mjs|With Spaces/)
      return true
    })
  }
  const [executable,args,options]=spawn.mock.calls[0].arguments
  assert.equal(executable,'Python With Spaces')
  assert.deepEqual(args.slice(0,3),['-I','-B','-c'])
  assert.equal(args[4],fileURLToPath(new URL('../tools/surface-check.py',import.meta.url)))
  assert.equal(options.shell,false)
  assert.equal(options.windowsHide,true)
  assert.deepEqual(options.stdio,['pipe','pipe','ignore'])
  assert.ok(options.timeout>0&&options.maxBuffer<=65536)
  assert.deepEqual(options.input,Buffer.concat([pixel,pixel]))
})

test('exact opaque frames keep verification flags independent',real,()=>{
  const frame=Buffer.alloc(16*19*4,pixel)
  const copy=Buffer.from(frame)
  const options={width:16,height:19,python}
  const unconfirmed=compareRGBA(frame,copy,options)
  assert.equal(unconfirmed.identical,true)
  assert.equal(unconfirmed.ssim,1)
  assert.deepEqual(unconfirmed.deltaE00,{mean:0,median:0,p95:0})
  assert.deepEqual(unconfirmed.diagnostics,['camera_unverified','exposure_unverified'])
  const confirmed=compareRGBA(frame,copy,{...options,cameraVerified:true,exposureVerified:true})
  assert.deepEqual(confirmed.callerVerified,{camera:true,exposure:true})
  assert.deepEqual(confirmed.diagnostics,[])
  assert.deepEqual(frame,copy)
})

test('altered real reports never reach surface acceptance or disclose extra fields',real,t=>{
  const opts={width:12,height:12,cameraVerified:true,exposureVerified:true,python}
  const black=Buffer.alloc(12*12*4,Buffer.from([0,0,0,255])),white=Buffer.alloc(black.length,255)
  const same=compareRGBA(black,black,opts),different=compareRGBA(black,white,opts)
  const limits={minSSIM:.99,maxP95:1,maxTileMean:1,minTileSSIM:.98}
  assert.equal(compareSurfaces(same,limits).ok,true)
  assert.equal(compareSurfaces(different,limits).ok,false)

  let stdout
  t.mock.method(childProcess,'spawnSync',()=>({status:0,stdout}))
  const reject=(after,report)=>{
    stdout=Buffer.from(JSON.stringify(report))
    assert.throws(()=>compareSurfaces(compareRGBA(black,after,opts),limits),error=>{
      assert.equal(error.code,'ERR_SURFACE_REPORT')
      assert.doesNotMatch(String(error.stack)+error.message+JSON.stringify(error),/SYNTHETIC_MARKER/)
      return true
    })
  }
  const extra='SYNTHETIC_MARKER'
  reject(white,{...same,identical:false,extra})
  reject(white,{...same,identical:false})
  reject(black,{...different,identical:true})
  for(const path of [[],['method'],['callerVerified'],['deltaE00'],['worst'],['worst','ssim'],['worst','deltaE00']]){
    const report=structuredClone(different)
    path.reduce((node,key)=>node[key],report).extra=extra
    reject(white,report)
  }
  for(const alter of [
    r=>{r.size={0:12,1:12}},r=>r.size.push(extra),r=>{delete r.method},
    r=>{r.method.input=extra},r=>{r.method.window=[12,12]},r=>{r.method.exposureCompensation=true},
    r=>{r.callerVerified.camera=false},r=>r.diagnostics.push(extra),r=>{r.worst.ssim.xywh[0]=2},
    r=>{r.deltaE00.mean=0},r=>{r.worst.deltaE00.mean=0},r=>{r.deltaE00.p95=0},
    r=>{r.deltaE00.median=0},r=>{r.deltaE00.median=r.deltaE00.p95+1},
    r=>{r.deltaE00.median=r.deltaE00.p95=10*r.deltaE00.mean},
    r=>{r.ssim=1},r=>{r.worst.ssim.value=1},r=>{r.worst.deltaE00.mean=1}
  ]){
    const report=structuredClone(different)
    alter(report)
    reject(white,report)
  }
  for(const alter of [
    r=>{r.ssim=.99},r=>{r.worst.ssim.value=.99},r=>{r.deltaE00.mean=.01},
    r=>{r.deltaE00.p95=.01},r=>{r.worst.deltaE00.mean=.01}
  ]){
    const report=structuredClone(same)
    alter(report)
    reject(black,report)
  }
})

test('equal luminance, corner edits and zero percentile boundaries are legitimate',real,()=>{
  // Exactly equal encoded Y' in real arithmetic, but distinct sRGB colours.
  const a=Buffer.from([0,10,0,255]),b=Buffer.from([17,0,49,255])
  const tint=compareRGBA(a,b,{width:1,height:1,python})
  assert.ok(tint.ssim>1-1e-12&&tint.deltaE00.mean>0)

  const before=Buffer.alloc(12*12*4,a),after=Buffer.from(before)
  for(const index of [0,11,132,143])b.copy(after,index*4)
  const edges=compareRGBA(before,after,{width:12,height:12,python})
  assert.ok(edges.worst.deltaE00.mean>0&&edges.worst.deltaE00.mean<edges.deltaE00.mean)
  assert.equal(edges.deltaE00.p95,0)

  const strip=Buffer.alloc(21*4,a),edited=Buffer.from(strip)
  b.copy(edited)
  const border=compareRGBA(strip,edited,{width:21,height:1,python})
  assert.ok(border.deltaE00.mean>0&&border.deltaE00.p95===0)
  b.copy(edited,4)
  assert.ok(compareRGBA(strip,edited,{width:21,height:1,python}).deltaE00.p95>0)
})

test('single-window colour means allow rounding differences in both Python paths',real,t=>{
  const a=Buffer.alloc(11*11*4,Buffer.from([0,10,0,255]))
  const b=Buffer.alloc(a.length,Buffer.from([17,0,49,255]))
  const options={width:11,height:11,python}
  const normal=compareRGBA(a,b,options)
  // Run the bundled scalar fallback without site packages such as NumPy.
  const spawn=childProcess.spawnSync
  t.mock.method(childProcess,'spawnSync',(exe,args,opts)=>spawn(exe,['-S',...args],opts))
  const scalar=compareRGBA(a,b,options)
  for(const report of [normal,scalar]){
    assert.ok(report.deltaE00.mean>0&&Math.abs(report.deltaE00.mean-report.worst.deltaE00.mean)<1e-10)
    assert.ok(Math.abs(report.deltaE00.mean-normal.deltaE00.mean)<1e-10)
  }
})

test('top-left coordinates and a small local change survive a large binary pipe',real,()=>{
  const width=640,height=360
  const before=Buffer.alloc(width*height*4,Buffer.from([128,128,128,255]))
  const after=Buffer.from(before)
  for(let y=46;y<57;y++)for(let x=205;x<216;x++){
    const offset=(y*width+x)*4
    after.fill(255*((x+y)%2),offset,offset+3)
  }
  const saved=Buffer.from(after)
  const report=compareRGBA(before,after,{width,height,cameraVerified:true,python})
  assert.deepEqual(report.size,[width,height])
  assert.equal(report.identical,false)
  assert.ok(report.ssim<1&&report.deltaE00.mean>0)
  assert.equal(report.deltaE00.p95,0)
  assert.deepEqual(report.diagnostics,['exposure_unverified'])
  for(const area of Object.values(report.worst))assert.deepEqual(area.xywh,[205,46,11,11])
  assert.ok(report.worst.ssim.value<.01&&report.worst.deltaE00.mean>30)
  assert.deepEqual(after,saved)
})

test('a single warmer pane passes both full-frame checks and fails the local colour check',real,()=>{
  const width=640,height=360
  const before=Buffer.alloc(width*height*4,255)
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=(y*width+x)*4
    const mullion=x%16<2||y%18<2
    const shade=(Math.floor(x/16)*7+Math.floor(y/18)*11)%25+(x*7+y*13)%5
    before[i]=(mullion?56:80)+shade
    before[i+1]=(mullion?66:112)+shade
    before[i+2]=(mullion?71:134)+shade
  }
  // Tint just 14 × 16 glass pixels. Keep the framing and grain intact.
  const left=23*16+2,top=10*18+2
  const after=Buffer.from(before)
  for(let y=top;y<top+16;y++)for(let x=left;x<left+14;x++){
    const i=(y*width+x)*4
    after[i]+=8
    after[i+1]+=4
    after[i+2]+=1
  }
  const report=compareRGBA(before,after,{width,height,cameraVerified:true,exposureVerified:true,python})
  assert.deepEqual(report.diagnostics,[])
  assert.equal(report.identical,false)
  assert.ok(report.ssim>=.9999&&report.ssim<1)
  assert.ok(report.deltaE00.p95<=.15)
  assert.ok(report.deltaE00.mean>0&&report.deltaE00.mean<.01)
  const area=report.worst.deltaE00
  assert.ok(area.mean>.9)
  const [x,y,w,h]=area.xywh
  assert.deepEqual([w,h],[11,11])
  assert.ok(x>=left&&x+w<=left+14&&y>=top&&y+h<=top+16)
})

test('one-pixel luminance and colour values match the analytical endpoints',real,()=>{
  const black=Buffer.from([0,0,0,255]),white=Buffer.alloc(4,255)
  const report=compareRGBA(black,white,{width:1,height:1,exposureVerified:true,python})
  assert.ok(Math.abs(report.ssim-.0001/1.0001)<1e-12)
  assert.ok(Math.abs(report.deltaE00.mean-100)<1e-6)
  assert.deepEqual(report.diagnostics,['camera_unverified','reduced_window'])
})
