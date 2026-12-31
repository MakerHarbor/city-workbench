import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,writeFileSync,rmSync,rmdirSync,unlinkSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openFrameCache} from '../lib/frame-cache.mjs'
import {packEnvironment} from '../lib/radiance.mjs'
import {HDRLoader} from '../vendor/dusk-three.mjs'
test('resume only matching frames and repair lost, stale and corrupt output independently',t=>{
 const dir=mkdtempSync(join(tmpdir(),'city-frames-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const cache=openFrameCache(dir),deps={scene:'ab',pose:[1,2]},frame=Buffer.from([255,216,55,255,217])
 assert.throws(()=>cache.save(0,deps,Buffer.from([1])))
 for(let i=0;i<3;i++)cache.save(i,deps,frame)
 assert.ok(cache.read(0,deps))
 assert.equal(cache.read(0,{...deps,pose:[2,4]}),null)
 writeFileSync(join(dir,'001.jpg'),Buffer.from([255,216,78,255,217]))
 unlinkSync(join(dir,'002.jpg'))
 assert.deepEqual([0,1,2].filter(i=>!cache.read(i,deps)),[1,2])
 writeFileSync(join(dir,'000.jpg.json'),'{')
 assert.equal(cache.read(0,deps),null)
 assert.throws(()=>cache.read(-1,deps))
})
const image=Buffer.from([255,216,56,255,217])
const hash=x=>createHash('sha256').update(x).digest('hex')
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'city-frames-')),file=join(dir,'002.jpg')
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 return {dir,file,record:file+'.json',cache:openFrameCache(dir)}
}

test('resume binds every dependency, explicit nulls and frame number without assuming an app schema',t=>{
 const {cache}=fixture(t)
 const eye=Object.freeze([1,2,0])
 const controls=Object.assign(Object.create(null),{samples:8,blur:false})
 const deps=Object.freeze({i:-22,args:[eye,eye,-.5,null],viewport:{width:120,height:60},
   scene:null,app:'v2',policy:controls,photos:['hash'],heading:null})
 const saved=cache.save(2,deps,image)
 const reordered={...Object.fromEntries(Object.entries(deps).reverse()),args:[[1,2,0],[1,2,0],-.5,null],policy:{blur:false,samples:8}}
 assert.deepEqual(cache.read(2,reordered),saved)
 for(const name of Object.keys(deps)){
   const missing={...deps};delete missing[name]
   assert.equal(cache.read(2,missing),null,name)
 }
 for(const changed of [{app:'v3'},{scene:'other'},{viewport:{width:120,height:61}},
   {args:[eye,[1,2,-0],-.5,null]},{photos:['other']},{policy:{samples:8,blur:true}},{heading:''}]){
   assert.equal(cache.read(2,{...deps,...changed}),null)
 }
 assert.deepEqual(cache.read(2,deps),saved)
 assert.notEqual(cache.save(9,deps,image).key,saved.key)
 assert.deepEqual(cache.read(0,['scene',{}]),null)
 assert.deepEqual(cache.save(0,['scene',{}],image),cache.read(0,['scene',{}]))
})

test('invalid dependencies fail even on a cold cache, before any callback or output write',t=>{
 const {cache,dir}=fixture(t),deps={scene:null},saved=cache.save(2,deps,image)
 let calls=0
 const observe=()=>{calls++;return 0}
 const loop={};loop.self=loop
 const bad=[undefined,NaN,Infinity,-Infinity,1n,Symbol(),()=>{},new Set(),new Map(),new Date(0),
   Buffer.from([1]),new Float32Array([2]),Object.create({value:5}),loop,
   {toJSON:observe},new Proxy({x:1},{ownKeys:observe,get:observe}),[,1],[undefined],
   Object.assign([1],{extra:true}),Object.defineProperty([0],'0',{get:observe}),
   Object.defineProperty({a:0},'b',{value:1}),Object.defineProperty({},'x',{enumerable:true,get:observe}),
   {[Symbol('hidden')]:1}]
 for(const input of [null,false,1,'',{},[],{...deps,policy:undefined},...bad.map(scene=>({scene}))]){
   assert.throws(()=>cache.read(2,input),TypeError)
   assert.throws(()=>cache.read(3,input),TypeError)
   assert.throws(()=>cache.save(2,input,image),TypeError)
 }
 assert.equal(calls,0)
 assert.deepEqual(cache.read(2,deps),saved)
 assert.deepEqual(readdirSync(dir).sort(),['002.jpg','002.jpg.json'])
 for(const index of [-1,2.1,NaN,'2',2**53]){
   assert.throws(()=>cache.read(index,deps),RangeError)
   assert.throws(()=>cache.save(index,deps,image),RangeError)
 }
})

test('stale keys, duplicate fields and migrated or cross-wired records cause a local cache miss',t=>{
 const {cache,file,record}=fixture(t)
 const deps={scene:'hash',settings:null},first=cache.save(2,deps,image)
 const other=Buffer.from([255,216,99,255,217]),nine=cache.save(9,deps,other)
 const write=s=>writeFileSync(record,JSON.stringify(s)+'\n')
 const corrupt=[{...first,index:9},{...first,index:'2'},{...first,index:null},{...first,bytes:'5'},
   {...first,key:hash(JSON.stringify(deps))},{...first,sha256:null},{...first,extra:true},null,[],{}]
 for(const state of corrupt){
   write(state)
   assert.equal(cache.read(2,deps),null)
 }
 writeFileSync(record,JSON.stringify(first).replace('{"index":2','{"index":9,"index":2')+'\n')
 assert.equal(cache.read(2,deps),null)
 writeFileSync(file,other)
 for(const state of [nine,{...nine,index:2},{...first,sha256:nine.sha256}]){
   write(state)
   assert.equal(cache.read(2,deps),null)
 }
 assert.deepEqual(cache.read(9,deps),nine)
 assert.deepEqual(cache.save(2,deps,image),first)
 assert.deepEqual(cache.read(2,deps),first)
})

test('reject damaged JPEG boundaries on both paths, preserve a good pair after a rejected save',t=>{
 const {cache,file,record}=fixture(t),deps={scene:'hash'}
 const saved=cache.save(2,deps,image),raw=readFileSync(record)
 // Even a consistent checksum and v2 record cannot make invalid markers valid.
 const signed=bytes=>{
   const sha256=hash(bytes),key=hash(JSON.stringify(['frame-cache/v2',2,hash(JSON.stringify(deps)),bytes.length,sha256]))
   return JSON.stringify({index:2,key,bytes:bytes.length,sha256})+'\n'
 }
 assert.equal(raw.toString(),signed(image))
 for(const bytes of [Buffer.alloc(0),Buffer.from([255,216,56,255,0]),Buffer.from([0,216,56,255,217])]){
   assert.throws(()=>cache.save(2,deps,bytes),/JPEG/)
   assert.deepEqual(cache.read(2,deps),saved)
   writeFileSync(file,bytes)
   writeFileSync(record,signed(bytes))
   assert.equal(cache.read(2,deps),null)
   cache.save(2,deps,image)
   assert.deepEqual(readFileSync(record),raw)
 }
 unlinkSync(record)
 assert.equal(cache.read(2,deps),null)
 mkdirSync(record)
 assert.throws(()=>cache.read(2,deps),e=>['EISDIR','EPERM','EACCES'].includes(e.code))
})

test('interrupted commit does not hide I/O failures, reuse mismatched output or clear a shared file',t=>{
 const {dir,cache,file,record}=fixture(t),deps={scene:'base'}
 const neighbor=cache.save(9,deps,image),old=cache.save(2,deps,image),oldRecord=readFileSync(record)
 const sentinel=join(dir,'different-job.part')
 writeFileSync(sentinel,'keep')
 unlinkSync(record)
 mkdirSync(record) // Force a failed rename after the image has been replaced.
 const other=Buffer.from([255,216,77,255,217])
 assert.throws(()=>cache.save(2,{scene:'new'},other),e=>['EISDIR','EPERM','EACCES','EEXIST','ENOTEMPTY'].includes(e.code))
 assert.deepEqual(readFileSync(file),other)
 assert.deepEqual(readdirSync(dir).filter(name=>name.endsWith('.part')),['different-job.part'])
 rmdirSync(record)
 writeFileSync(record,oldRecord)
 assert.equal(cache.read(2,deps),null)
 assert.equal(cache.read(2,{scene:'new'}),null)
 assert.deepEqual(cache.save(2,deps,image),old)
 assert.deepEqual(cache.read(2,deps),old)
 assert.deepEqual(cache.read(9,deps),neighbor)
 assert.equal(readFileSync(sentinel,'utf8'),'keep')
})

test('Radiance output decodes in the viewer with correct peak position and radiance',()=>{
 const w=258,h=129,source=Buffer.alloc(w*h*4)
 source.set([128,128,128,130],4*(64*w+64))
 const {data,brightest,peak}=packEnvironment({w,h,rgbe:source.toString('base64')})
 const parsed=new HDRLoader().parse(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength))
 assert.equal(parsed.width,w);assert.equal(parsed.height,h)
 assert.ok(Math.abs(peak-2)<.0001&&brightest[2]<-.999)
 assert.throws(()=>packEnvironment({w,h,rgbe:''}))
})
