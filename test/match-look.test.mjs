import assert from 'node:assert/strict'
import test from 'node:test'
import {applyLook,decide,describe,error,fit,matrix,neutral} from '../lib/match-look.mjs'

const samples=Uint8Array.from({length:300*9},(_,i)=>{
 const band=Math.floor(i/900),p=Math.floor(i/3)
 return (p*17)%100+55+band*19+[12,-4,6][i%3]
})
test('an exact display match leaves the original untouched',()=>{
 const start=describe(samples)
 const trial=fit(samples,start)
 assert.equal(error(start,trial.predicted),0)
 assert.equal(decide(start,trial.predicted,start),'insufficient improvement')
 assert.deepEqual(trial.settings,neutral)
 assert.deepEqual(matrix(neutral),[1,0,0,0,0,0,1,0,0,0,0,0,1,0,0,0,0,0,1,0])
})

test('corrects a known bias within a bounded search',()=>{
 const target=describe(samples,{...neutral,gain:.915,warmth:.0385})
 const start=describe(samples)
 const result=fit(samples,target)
 assert.equal(decide(start,result.predicted,target),'accepted')
 assert.ok(result.trials<=41)
 assert.ok(error(result.predicted,target)<.35*error(start,target))
 assert.deepEqual(result,fit(samples,target))
 assert.ok(result.settings.warmth>0&&result.settings.gain<1)
})

test('suppresses clipped, low-information, locally degraded or unsafe results',()=>{
 const start=describe(samples)
 const target=describe(samples,{...neutral,gain:.915,warmth:.0385})
 assert.equal(decide(start,{...target,clip:.02},target),'increased clipping')
 assert.match(decide(start,target,describe(new Uint8Array(samples.length))),/too much clipping/)
 assert.equal(decide(start,target,describe(new Uint8Array(samples.length).fill(127))),'low information photo')
 const partial=structuredClone(target)
 partial.rows[2].warmth+=100
 assert.equal(decide(start,partial,target),'one horizontal band regressed')
 const soft=structuredClone(target)
 soft.rows[2].p90-=25
 assert.equal(decide(start,soft,target),'local contrast loss')
 for(const gain of [NaN,Infinity,1.3,'1.0']){
  assert.throws(()=>matrix({...neutral,gain}),/Unsafe/)
 }
 assert.throws(()=>describe(Uint8Array.of(22)),/Three/)
})

test('grades the world alone, leaves credits and embedded data intact and avoids double fitting',()=>{
 const s='<canvas id="world"></canvas><details></details><footer>Credit</footer><script id="district-data">record</script>'
 const copy=applyLook(s,{...neutral,gain:1.1})
 assert.ok(copy.includes('<footer>Credit</footer><script id="district-data">record</script>'))
 assert.match(copy,/Original colors/)
 assert.match(copy,/color-interpolation-filters="sRGB"/)
 assert.throws(()=>applyLook(copy,neutral),/original/)
 assert.throws(()=>applyLook('<html></html>',neutral),/original/)
})
