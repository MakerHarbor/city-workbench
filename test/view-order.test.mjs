import {test} from 'node:test'
import assert from 'node:assert/strict'
import {viewOrder,compareSurfaces} from '../lib/view-order.mjs'
test('picks are deterministic, cuts separate neighbourhoods, direct seeks alternate ends',()=>{
 const p=viewOrder({frames:9,selected:[7,1,4,5,4],cuts:[4,6]})
 assert.deepEqual(p.direct,[1,7,4,5])
 assert.deepEqual(p.forward,[0,1,4,5,6,7])
 assert.deepEqual(p.reverse,[8,7,5,4,3,2,1])
 assert.deepEqual(p.return,[1,4,5,7])
 assert.deepEqual(p.adjacent,[[4,5]])
 assert.deepEqual(viewOrder({frames:3,selected:[1],all:true}).reverse,[2,1,0])
 assert.deepEqual(viewOrder({frames:2,selected:[0,1],cuts:[1]}).adjacent,[])
})
test('out-of-range, sparse and unbounded inputs fail',()=>{
 for(const selected of [[1.3],[2],[-2],new Array(1),[]])assert.throws(()=>viewOrder({frames:2,selected}))
 assert.throws(()=>viewOrder({frames:2,selected:[1],warmup:Infinity}))
})
test('a plausible average cannot compensate a missing local feature or unknown exposure',()=>{
 const limits={minSSIM:.999,maxP95:.3,maxTileMean:.9,minTileSSIM:.97}
 const data={ssim:1,deltaE00:{p95:0},worst:{deltaE00:{mean:0},ssim:{value:1}}}
 assert.deepEqual(compareSurfaces(data,limits).failed,['unverifiedCapture'])
 data.callerVerified={camera:true,exposure:true}
 assert.ok(compareSurfaces(data,limits).ok)
 data.worst.deltaE00.mean=1
 assert.deepEqual(compareSurfaces(data,limits).failed,['localColour'])
 assert.throws(()=>compareSurfaces(data,{}))
 assert.throws(()=>compareSurfaces({...data,ssim:NaN},limits))
})
