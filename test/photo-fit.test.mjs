import test from 'node:test'
import assert from 'node:assert/strict'
import {fitPhoto,fitRoof} from '../lib/photo-fit.mjs'

const pinhole=([x,y,h])=>[600-400*y/x,400-400*(h-20)/x]
const pano=([x,y,h])=>[600-400*Math.atan2(y,x),400+400*Math.atan2(20-h,Math.hypot(x,y))]
function input(projection='pinhole'){
  const pixel=projection==='pinhole'?pinhole:pano
  const row=(id,point)=>({id,point,pixel:pixel(point)})
  return {
    width:1200,height:800,camera:[0,0,20],projection,headingRad:0,tolerancePx:1,
    controls:[row('a',[100,60,42]),row('b',[130,-30,54]),row('c',[90,-50,19])],
    checks:[row('d',[110,15,30])],
    targets:[{...row('tile',[100,0,63.1]),point:[100,0,16],source:'placeholder'}]
  }
}
function roof(){
  const sample=q=>pinhole([100+20*q,25-q*50,30+q*40])
  return {id:'facade',ring:[[100,25],[100,-25],[120,-25],[120,25]],
    top:70,samples:[sample(0),sample(.3),sample(1)],checks:[sample(.1),sample(.7)]}
}
for(const projection of ['pinhole','equirectangular'])test('recover height with '+projection,()=>{
  const data=input(projection),snapshot=structuredClone(data)
  const fit=fitPhoto(data)
  assert.equal(fit.status,'passed')
  assert.ok(fit.validation.rmsPx<1e-9)
  const target=fit.targets[0]
  assert.ok(Math.abs(target.suggestedHeight-63.1)<1e-9)
  assert.ok(target.sensitivityRange[0]<63.1&&target.sensitivityRange[1]>63.1)
  assert.deepEqual(data,snapshot)
})
test('preserve known evidence and reject occluded or ambiguous observations',()=>{
  for(const [patch,reason] of [
    [{source:'field'},'preserve-source'],[{source:'levels'},'preserve-source'],[{occluded:true},'occluded'],
    [{pixel:[610,210]},'horizontal-mismatch'],[{pixel:[600,416]},'within-uncertainty'],
    [{point:[100,120,16],pixel:[120,100]},'outside-control-span']
  ]){
    const data=input()
    Object.assign(data.targets[0],patch)
    const result=fitPhoto(data).targets[0]
    assert.equal(result.suggestedHeight,null)
    assert.ok(result.reasons.includes(reason))
    if(patch.occluded)assert.equal(result.estimatedHeight,null)
  }
})
test('checking points cannot tune the fit or quietly disappear',()=>{
  const data=input(),baseline=fitPhoto(data)
  data.checks[0].pixel[0]+=39
  const shifted=fitPhoto(data)
  assert.equal(shifted.status,'review')
  assert.deepEqual(shifted.calibration,baseline.calibration)
  assert.equal(shifted.targets[0].suggestedHeight,null)
  data.checks=[]
  assert.equal(fitPhoto(data).status,'review')
  data.checks=[{...data.controls[0],id:'again'}]
  assert.throws(()=>fitPhoto(data),/only be used once/)
})
test('reject degenerate controls, invalid measurements and unknown projection',()=>{
  assert.throws(()=>fitPhoto({...input(),controls:[]}),/three controls/)
  const data=input()
  data.controls.forEach(r=>{r.point[1]=0})
  assert.throws(()=>fitPhoto(data),/angular spread/)
  assert.throws(()=>fitPhoto({...input(),camera:[0,0,NaN]}),/camera/)
  assert.throws(()=>fitPhoto({...input(),projection:'fisheye'}),/projection/)
  assert.throws(()=>fitPhoto({...input(),headingRad:undefined}),/headingRad/)
  data.controls[1].pixel[0]=1200
  assert.throws(()=>fitPhoto(data),/Out-of-image/)
})
test('nonlinear projection of a sloped roof keeps its supplied maximum',()=>{
  const data=input(),profile=roof()
  const fitted=fitRoof(data,profile)
  assert.deepEqual(fitPhoto({...data,roof:profile}).roof,fitted)
  assert.equal(fitted.status,'passed')
  assert.equal(fitted.profile.at(-1)[1],70)
  assert.ok(Math.abs(fitted.profile[1][0]-.3)<1e-8)
  assert.ok(fitted.validation.afterRmsPx<1e-7)
  assert.ok(fitted.validation.beforeRmsPx>45)
  profile.ring.push(profile.ring[0])
  assert.deepEqual(fitRoof(data,profile),fitted)
})
test('failed or missing roof validation blocks downstream changes',()=>{
  const data=input()
  const profile=roof()
  profile.checks[0][1]+=17
  const failed=fitPhoto({...data,roof:profile})
  assert.equal(failed.status,'review')
  assert.equal(failed.targets[0].suggestedHeight,null)
  profile.checks=[]
  assert.equal(fitRoof(data,profile).status,'review')
  profile.checks=[profile.samples[1]]
  assert.throws(()=>fitRoof(data,profile),/Distinct/)
  profile.checks=[]
  profile.samples.reverse()
  assert.throws(()=>fitRoof(data,profile),/left to right/)
})
