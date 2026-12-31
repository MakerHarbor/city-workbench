// Local, synchronous adapter for pre-registered display frames. Python is a
// trusted executable selected by the caller. It never comes from image data.
import childProcess from 'node:child_process'
import {Buffer} from 'node:buffer'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'

const checker=fileURLToPath(new URL('../tools/surface-check.py',import.meta.url))
const maxPixels=16*1024*1024
const maxSide=16384

// Keep the program constant. Send two packed binary frames in sequence and
// receive a single JSON document. Isolated Python ignores the working directory
// and PYTHONPATH. No shell, media files, FFmpeg or bytecode cache are needed.
const program=`
import sys
if sys.version_info < (3,8):
    sys.exit(38)
import json, runpy
compare = runpy.run_path(sys.argv[1])["compare_images"]
w, h = int(sys.argv[2]), int(sys.argv[3])
size = w*h*4
stream = sys.stdin.buffer
left, right = stream.read(size), stream.read(size)
if len(left) != size or len(right) != size or stream.read(1):
    sys.exit(41)
result = compare((w,h,left), (w,h,right), camera_verified=sys.argv[4]=="1",
                 exposure_verified=sys.argv[5]=="1")
sys.stdout.write(json.dumps(result, allow_nan=False, separators=(",",":")))
`

function failure(code,message){
  // Never forward child stderr, argv, file paths, input pixels or exceptions.
  const error=new Error(message)
  error.code=code
  error.stack=error.toString()
  return error
}

function valid(report,w,h,camera,exposure,changed){
  const side=Math.min(11,w,h)
  const score=x=>Number.isFinite(x)&&x>=-1&&x<=1
  const colour=x=>Number.isFinite(x)&&x>=0
  const box=r=>Array.isArray(r)&&r.length===4&&r.every(Number.isSafeInteger)&&
    r[0]>=0&&r[1]>=0&&r[2]===side&&r[3]===side&&r[0]+side<=w&&r[1]+side<=h
  const ssim=report?.ssim,{mean,median,p95}=report?.deltaE00??{}
  const {value:low,xywh:lo}=report?.worst?.ssim??{}
  const {mean:high,xywh:hi}=report?.worst?.deltaE00??{}
  if(!score(ssim)||!score(low)||!box(lo)||!box(hi)||![mean,median,p95,high].every(colour))return false

  // Pin the entire compare_images contract, including its method and units.
  // Only validated numbers and boxes may vary in a child's response.
  const warnings=[]
  if(!camera)warnings.push('camera_unverified')
  if(!exposure)warnings.push('exposure_unverified')
  if(side<11)warnings.push('reduced_window')
  if(!isDeepStrictEqual(report,{
    size:[w,h],identical:changed===0,ssim,deltaE00:{mean,median,p95},
    worst:{ssim:{value:low,xywh:lo},deltaE00:{mean:high,xywh:hi}},
    method:{
      input:'opaque sRGB8 assumed, no ICC transform',
      ssim:"encoded Y' 0.2126/0.7152/0.0722 in [0,1], Gaussian sigma 1.5, population, K1=.01 K2=.03",
      deltaE00:'linearized sRGB to CIELAB D65 2 deg, unit weights, linear percentiles',
      regions:'valid sliding windows, stride 1, minimum SSIM and maximum mean deltaE00',
      window:[side,side],exposureCompensation:false
    },
    callerVerified:{camera,exposure},diagnostics:warnings
  }))return false
  if(!changed)return ssim===1&&low===1&&mean===0&&median===0&&p95===0&&high===0&&
    lo[0]===0&&lo[1]===0&&hi[0]===0&&hi[1]===0

  // Distinct RGB values can have identical luminance. Scalar Python sums
  // one SSIM per window, so allow for accumulation error.
  const pixels=w*h,windows=(w-side+1)*(h-side+1)
  const epsilon=windows*Number.EPSILON
  if(low>ssim+epsilon||ssim>1-(1-low)/windows+epsilon)return false

  // Each window fits inside the frame and a covering grid includes every
  // pixel. Corner-only edits can make the largest window mean < frame mean.
  const total=mean*pixels,peak=high*side*side,cover=Math.ceil(w/side)*Math.ceil(h/side)
  const slack=1+1e-12
  if(!mean||!high||!Number.isFinite(total)||peak>total*slack||total>peak*cover*slack)return false
  // A linearly interpolated percentile bounds the samples on either side.
  // Unchanged pixels contribute exact zeros. No sample exceeds peak.
  const percentile=(q,value)=>{
    const rank=q*(pixels-1),above=pixels-Math.ceil(rank),below=Math.floor(rank)+1
    return (value>0)===(changed>=above)&&value<=peak*slack&&
      value*above<=total*slack&&total<=(value*below+peak*(pixels-below))*slack
  }
  return median<=p95&&percentile(.5,median)&&percentile(.95,p95)
}

/**
 * Compare two top-left, row-major, opaque sRGB8 RGBA Buffers at one scale.
 * The caller verifies camera and exposure separately. Returns the original
 * compare_images report synchronously. Missing Python and failed checks throw.
 */
export function compareRGBA(before,after,{width,height,cameraVerified=false,exposureVerified=false,python='python'}={}){
  if(![width,height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=maxSide)||width*height>maxPixels)
    throw new RangeError('Use positive integer dimensions up to 16384 per side and 16777216 pixels')
  if(typeof cameraVerified!=='boolean'||typeof exposureVerified!=='boolean')
    throw new TypeError('Camera and exposure verification flags must be booleans')
  if(typeof python!=='string'||!python.trim()||python.startsWith('-')||/[\x00-\x1f]/.test(python))
    throw new TypeError('Supply one trusted Python executable name or path')
  const bytes=width*height*4
  for(const frame of [before,after]){
    if(!Buffer.isBuffer(frame)||frame.length!==bytes)
      throw new TypeError('Expected two RGBA Buffers of width × height × 4 bytes each')
  }
  let changed=0
  for(let i=0;i<bytes;i+=4){
    if(before[i+3]!==255||after[i+3]!==255)
      throw new RangeError('Only opaque RGBA is supported. Composite both frames over the same background')
    if(before[i]!==after[i]||before[i+1]!==after[i+1]||before[i+2]!==after[i+2])changed++
  }
  const args=['-I','-B','-c',program,checker,String(width),String(height),
    cameraVerified?'1':'0',exposureVerified?'1':'0']
  let child
  try{
    child=childProcess.spawnSync(python,args,{
      shell:false,windowsHide:true,stdio:['pipe','pipe','ignore'],
      input:Buffer.concat([before,after]),maxBuffer:64*1024,
      timeout:15000+Math.ceil(width*height*.015),killSignal:'SIGKILL'
    })
  }catch{
    throw failure('ERR_SURFACE_PYTHON','Unable to start Python. Supply a working Python 3.8+ executable')
  }
  if(['ENOENT','EACCES','EPERM'].includes(child.error?.code)||child.status===38)
    throw failure('ERR_SURFACE_PYTHON','Python 3.8+ is unavailable. Set the python option to its executable')
  if(child.error?.code==='ETIMEDOUT')
    throw failure('ERR_SURFACE_TIMEOUT','Surface comparison timed out. Try a smaller registered region')
  if(child.error||child.status!==0||child.signal)
    throw failure('ERR_SURFACE_COMPARE','Surface comparison failed. Check Python 3.8+ and the bundled surface checker')
  let result
  try{result=JSON.parse(child.stdout.toString('utf8'))}catch{}
  if(!valid(result,width,height,cameraVerified,exposureVerified,changed))
    throw failure('ERR_SURFACE_REPORT','The surface checker returned an invalid or inconsistent report')
  return result
}
