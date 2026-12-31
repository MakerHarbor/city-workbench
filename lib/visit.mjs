// Vendor-neutral helpers for visitor scenes. No provider requests or CRS conversion.
const validText = v => typeof v === 'string' && v.trim().length>0
export function longitudeLatitude(pair,order){
 if(!Array.isArray(pair)||pair.length!==2||!pair.every(Number.isFinite)||!['lnglat','latlng'].includes(order))throw Error('Declare axis order and supply two numbers')
 const [lng,lat]=order==='lnglat'?pair:[pair[1],pair[0]]
 if(Math.abs(lng)>180||Math.abs(lat)>90)throw RangeError('Angular coordinate out of range')
 return [lng,lat]
}
// A local linear display projection for a bounded WGS84 study. X east, Y up,
// Z south. Host supplies the datum-specific scale factors and ground heights.
export function regionalFrame({origin,order,crs,mx,mn,bounds}={}){
 if(crs!=='WGS84')throw Error('Supply WGS84 coordinates in one declared frame')
 const [lon,lat]=longitudeLatitude(origin,order)
 if(![mx,mn].every(v=>Number.isFinite(v)&&v>0)||!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite))throw Error('Invalid metric scale or extent')
 const [west,north,east,south]=bounds
 if(west>=east||north>=south)throw RangeError('Invalid east/south bounds')
 function check(x,z){
   if(!Number.isFinite(x)||!Number.isFinite(z)||x<west||x>east||z<north||z>south)throw RangeError('Point outside terrain extent')
 }
 function project(point,height){
   const [lng,phi]=longitudeLatitude(point,order)
   if(!Number.isFinite(height))throw TypeError('Specify ground height in metres')
   const x=(lng-lon)*mx,z=(lat-phi)*mn
   check(x,z)
   return [x,height,z]
 }
 function unproject(x,z){
   check(x,z)
   const [lng,phi]=longitudeLatitude([lon+x/mx,lat-z/mn],'lnglat')
   return order==='lnglat'?[lng,phi]:[phi,lng]
 }
 return Object.freeze({project,unproject})
}
// A brand may have multiple independent points in one building. Visits never inherit
// access from a neighbouring store or from a public parent organisation.
export function visitIndex(records){
 const byId=new Map(),byBuilding=new Map()
 for(const r of records){
  if(!validText(r?.id)||!validText(r.building)||byId.has(r.id))throw Error('Expected distinct venue IDs and building references')
  if(!['public','ticket','appointment','exterior','unknown','private'].includes(r.access))throw Error('Unknown access status')
  if(r.access==='private')continue
  const canRoute=['public','ticket'].includes(r.access)&&r.entranceVerified===true&&validText(r.entrance)
  const row=Object.freeze({id:r.id,building:r.building,access:r.access,canRoute,entrance:canRoute?r.entrance:null})
  byId.set(r.id,row)
  if(!byBuilding.has(r.building))byBuilding.set(r.building,[])
  byBuilding.get(r.building).push(row)
 }
 return {pick:id=>byId.get(id),at:building=>[...(byBuilding.get(building)||[])]}
}
// Bus updates must identify a direction and stop, and use producer time in UTC ms.
// An ETA cannot be reverse-engineered into a vehicle position.
export function busObservation(record,selection,now=Date.now(),ttl=90000){
 const empty=state=>({state,minutes:null,position:null})
 if(!record)return empty('unavailable')
 if(!Number.isFinite(now)||!Number.isFinite(ttl)||ttl<=0||!Number.isSafeInteger(record.observedAt))return empty('invalid')
 for(const k of ['route','direction','stop']){
  if(!validText(selection?.[k])||record[k]!==selection[k])return empty('mismatch')
 }
 const age=now-record.observedAt
 if(age<0)return empty('future')
 if(age>ttl)return empty('expired')
 if(!validText(record.source))return empty('invalid')
 let position=null
 if(record.position!=null){
  if(!validText(record.crs))return empty('invalid')
  try{position=longitudeLatitude(record.position,record.order)}catch{return empty('invalid')}
 }
 const minutes=Number.isSafeInteger(record.arrivesAt)&&record.arrivesAt>=now?Math.ceil((record.arrivesAt-now)/60000):null
 if(!position&&minutes===null)return empty('unavailable')
 return {state:position?'position':'eta',minutes,position,crs:position?record.crs:null,age,source:record.source,observedAt:record.observedAt}
}
// A small reference cache for model tiles. Pin the active route, and pass its true
// measured cost in bytes (decoded buffers and maps) rather than compressed size.
export function modelBudget(limit,dispose){
 if(!Number.isSafeInteger(limit)||limit<=0||typeof dispose!=='function')throw Error('Invalid model budget')
 const map=new Map();let used=0
 function touch(id){const entry=map.get(id);if(entry){map.delete(id);map.set(id,entry);return entry.asset}}
 function remove(id){const x=map.get(id);if(!x)return;map.delete(id);used-=x.cost;dispose(x.asset,id)}
 function put(id,asset,cost,pin=[]){
  if(!validText(id)||map.has(id)||asset==null||!Number.isSafeInteger(cost)||cost<1)throw Error('Invalid or duplicate model')
  const protectedIds=new Set(pin)
  let free=limit-used
  const discard=[]
  for(const [name,entry] of map){if(free>=cost)break;if(!protectedIds.has(name)){discard.push(name);free+=entry.cost}}
  if(free<cost)return false
  discard.forEach(remove);map.set(id,{asset,cost});used+=cost;return true
 }
 return {put,touch,remove,get used(){return used},clear(){for(const id of [...map.keys()])remove(id)}}
}
export function routeFrames(segments){
 const stops=[]
 for(const segment of segments){
  const {chain,line,direction,color}=segment
  if(!validText(direction)||!Array.isArray(chain)||chain.length<2||chain.some(s=>!validText(s.id)))throw Error('Invalid path segment')
  if(stops.length&&stops.at(-1).id!==chain[0].id)throw Error('Disconnected transfer')
  const via=!!stops.length
  if(via)stops.pop()
  for(let j=0;j<chain.length;j++)stops.push({...chain[j],line,direction,color,transfer:via&&j===0})
 }
 if(!stops.length)throw Error('Empty itinerary')
 return stops
}
