// Cache belongs to a single job. Use withRenderSlot around the producer.
import {readFileSync,writeFileSync,openSync,closeSync,renameSync,mkdirSync,unlinkSync} from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import {types} from 'node:util'
import {join} from 'node:path'
const sha=b=>createHash('sha256').update(b).digest('hex')
const atomic=(p,bytes)=>{
 const t=p+'.'+randomUUID()+'.part',fd=openSync(t,'wx')
 try{
  try{writeFileSync(fd,bytes)}finally{closeSync(fd)}
  renameSync(t,p)
 }catch(e){
  try{unlinkSync(t)}catch{} // Only the failed writer's own temporary file.
  throw e
 }
}

// Plain data only. Read descriptors so accessors, proxies and toJSON hooks cannot
// change the dependency set. Arrays are ordered, record field order is immaterial.
function encode(value,stack=new Set()){
 if(value===null||typeof value==='string'||typeof value==='boolean')return JSON.stringify(value)
 if(Number.isFinite(value))return Object.is(value,-0)?'-0':String(value)
 if(typeof value!=='object'||stack.has(value)||types.isProxy(value))
  throw TypeError('Use finite, acyclic frame dependencies')
 const array=Array.isArray(value),proto=Object.getPrototypeOf(value),keys=Reflect.ownKeys(value)
 if(array){
  if(proto!==Array.prototype||keys.pop()!=='length'||keys.length!==value.length||keys.some((k,i)=>k!==String(i)))
   throw TypeError('Use dense arrays without extra properties')
 }else{
  if((proto!==null&&proto!==Object.prototype)||keys.some(k=>typeof k!=='string'))
   throw TypeError('Use plain objects with string keys')
  keys.sort()
 }
 stack.add(value)
 const fields=keys.map(k=>{
  const d=Object.getOwnPropertyDescriptor(value,k)
  if(!d.enumerable||!Object.hasOwn(d,'value'))throw TypeError('Use enumerable data properties')
  return (array?'':JSON.stringify(k)+':')+encode(d.value,stack)
 })
 stack.delete(value)
 return (array?'[':'{')+fields.join(',')+(array?']':'}')
}
function dependencies(inputs){
 const text=encode(inputs)
 if(!inputs||typeof inputs!=='object'||text==='{}'||text==='[]')throw TypeError('Bind cache to inputs')
 return sha(text)
}

// Version 1 hashed lossy JSON and could not distinguish e.g. NaN from null.
// Bind both sides of the pair to the same frame, rejecting ambiguous old keys.
function manifest(index,id,bytes,sha256){
 const key=sha(JSON.stringify(['frame-cache/v2',index,id,bytes,sha256]))
 return {index,key,bytes,sha256}
}
const serialize=state=>JSON.stringify(state)+'\n'
const jpeg=b=>Buffer.isBuffer(b)&&b.length>=4&&b.readUInt16BE(0)===0xffd8&&b.readUInt16BE(b.length-2)===0xffd9

export function openFrameCache(folder){
 mkdirSync(folder,{recursive:true})
 const paths=n=>{
  if(!Number.isSafeInteger(n)||n<0)throw RangeError('Invalid frame number')
  const file=join(folder,String(n).padStart(3,'0')+'.jpg')
  return [file,file+'.json']
 }
 function read(n,inputs){
  const [file,record]=paths(n),id=dependencies(inputs)
  try{
   const raw=readFileSync(record,'utf8'),state=JSON.parse(raw)
   if(state?.index!==n||!Number.isSafeInteger(state.bytes)||state.bytes<4||
      typeof state.sha256!=='string'||!/^[a-f0-9]{64}$/.test(state.sha256))return null
   // Compare the writer's exact format too: JSON.parse alone accepts duplicate keys.
   const expected=manifest(n,id,state.bytes,state.sha256)
   if(raw!==serialize(expected))return null
   const data=readFileSync(file)
   return jpeg(data)&&data.length===state.bytes&&sha(data)===state.sha256?expected:null
  }catch(e){
   if(e.code==='ENOENT'||e instanceof SyntaxError)return null
   throw e
  }
 }
 function save(n,inputs,bytes){
  const [file,record]=paths(n),id=dependencies(inputs)
  if(!jpeg(bytes))throw TypeError('Missing JPEG boundary')
  const state=manifest(n,id,bytes.length,sha(bytes))
  // The manifest commits last. An interrupted replacement is a miss on resume.
  atomic(file,bytes);atomic(record,serialize(state))
  return state
 }
 return {read,save}
}
