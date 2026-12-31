import test from 'node:test'
import assert from 'node:assert/strict'
import {regionalFrame,busObservation,visitIndex,modelBudget,routeFrames,longitudeLatitude} from '../lib/visit.mjs'
test('world placement keeps x east, z south, elevation explicit and origins inside coverage',()=>{
 const config={origin:[114,22],order:'lnglat',crs:'WGS84',mx:100000,mn:110000,bounds:[-30000,-20000,30000,15000]}
 const f=regionalFrame(config)
 const [x,y,z]=f.project([113.8,22.1],87)
 assert.deepEqual([Math.round(x),y,Math.round(z)],[-20000,87,-11000])
 assert.deepEqual(f.unproject(x,z),[113.8,22.1])
 const alt=regionalFrame({...config,origin:[22,114],order:'latlng'})
 assert.deepEqual(alt.project([22.1,113.8],87),[x,y,z])
 assert.deepEqual(alt.unproject(x,z),[22.1,113.8])
 assert.throws(()=>regionalFrame({...config,crs:'GCJ02'}))
 assert.throws(()=>f.project([115,22],87))
 assert.throws(()=>f.project([114,22]))
 assert.throws(()=>f.unproject(0,30000))
 assert.throws(()=>regionalFrame({...config,mx:0}))
})
test('axis order is explicit and range checked',()=>{
 assert.deepEqual(longitudeLatitude([22.5,114],'latlng'),[114,22.5])
 assert.throws(()=>longitudeLatitude([114,22.5],'latlng'))
 assert.throws(()=>longitudeLatitude([0,1]))
})
test('one address may identify two venues, restricted and estimated entrances stay unroutable',()=>{
 const base={building:'site',access:'public',entranceVerified:true,entrance:'main'}
 const index=visitIndex([{...base,id:'a'},{...base,id:'b',entranceVerified:false},{...base,id:'c',access:'appointment'},{...base,id:'x',access:'private'}])
 assert.deepEqual(index.at('site').map(x=>x.entrance),['main',null,null])
 assert.equal(index.pick('x'),undefined)
 assert.throws(()=>visitIndex([{...base,id:'a'},{...base,id:'a'}]))
})
test('producer timestamp governs the freshness of an ETA. No position synthesized',()=>{
 const s={route:'R',direction:'Harbour',stop:'Pier'}
 const x={...s,observedAt:100000,arrivesAt:249000,source:'operator'}
 assert.equal(busObservation(x,s,130000).minutes,2)
 assert.equal(busObservation(x,s,130000).position,null)
 for(const [time,expected] of [[99999,'future'],[100000,'eta'],[190000,'eta'],[190001,'expired']]) assert.equal(busObservation(x,s,time).state,expected)
 assert.equal(busObservation({...x,direction:'Hill'},s,130000).state,'mismatch')
 const obs={...x,position:[0,0],order:'lnglat'}
 assert.equal(busObservation(obs,s,130000).state,'invalid')
 assert.equal(busObservation({...obs,crs:'WGS84'},s,130000).state,'position')
 assert.equal(busObservation(null,s,130000).state,'unavailable')
 assert.equal(busObservation({...x,arrivesAt:100000},s,130000).minutes,null)
})
test('a transfer is one station and a gap stops the preview',()=>{
 const line=(line,id)=>({line,direction:'outbound',chain:id.split('').map(id=>({id}))})
 const seq=routeFrames([line(1,'ab'),line(2,'bcd')])
 assert.equal(seq.length,4);assert.equal(seq[1].transfer,true);assert.equal(seq[1].line,2)
 assert.throws(()=>routeFrames([line(1,'ab'),line(2,'cd')]))
})
test('refusal does not evict an existing tile. Active models are pinned',()=>{
 const freed=[],pool=modelBudget(10,a=>freed.push(a))
 pool.put('a',1,4);pool.put('b',2,4);pool.touch('a')
 assert.equal(pool.put('x',9,8,['a']),false)
 assert.deepEqual(freed,[])
 assert.equal(pool.put('c',3,4,['b']),true)
 assert.deepEqual(freed,[1]);assert.equal(pool.used,8)
 pool.clear();assert.equal(pool.used,0);assert.deepEqual(freed,[1,2,3])
})
