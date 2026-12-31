// Fictional, metre-based district. No geographic origin or external services.
export function demo(){
 const features=[]
 let id=0
 function add(type,coordinates,properties){
  features.push({type:'Feature',id:++id,properties,geometry:{type,coordinates}})
 }
 function block(x,y,w,h,height,style){
  const a=x-w/2,b=y-h/2,c=x+w/2,d=y+h/2
  const props={building:'yes',style}
  if(height)props.height=height
  else props['building:levels']=3+id%4
  add('Polygon',[[[a,b],[c,b],[c,d],[a,d],[a,b]]],props)
 }
 const roads=[-216,-144,-72,0,72,144,216]
 for(const x of roads)add('LineString',[[x,-89],[x,177]],{highway:'residential',width:x===0?13:7})
 for(const y of [-89,-24,40,104,168])add('LineString',[[-247,y],[247,y]],{highway:'secondary',width:y===-89?10:7})
 for(let i=0;i<6;i++)for(let j=0;j<4;j++){
  const x=roads[i]+36,y=-56+64*j,k=i*4+j
  if(k===8||k===12||k===13||k===22)continue
  if(k===9||k===16||k===5||k===14||k===17){
   block(x-8,y+5,26,30,({9:81,16:48,5:62,14:55,17:71})[k],'tower')
   block(x+17,y,13,40,13,'clay')
   block(x-10,y-18,28,10,7,'cream')
  }else if(k===4||k===10||k===18){
   block(x,y+11,48,22,17,'cream')
   block(x+13,y-13,21,16,28,'tower')
   block(x-12,y-13,20,16,12,'clay')
  }else{
   for(const dx of [-13,13])for(const dy of [-12,12]){
    const m=(k+(dx>0?6:0)+(dy>0?3:0))%7
    block(x+dx,y+dy,18+m%4,16+m%5,m%3?8+3*m:null,['rust','cream','clay','sand','cream','teal','chalk'][m])
   }
  }
 }
 for(const x of [-232,232])for(let y=-66;y<170;y+=29)block(x,y,12,19,9+Math.abs(y%12),'chalk')
 // Ground grid is sampled in rows from south to north.
 const bounds=[-248,-178,248,182]
 const heights=Array.from({length:37},(_,j)=>Array.from({length:17},(_,i)=>
  j<7?-1:+(1.2+Math.max(0,j-9)*(.21+.09*Math.cos(i*.42))+Math.max(0,j-17)*(.2+.15*Math.sin(i*.7))).toFixed(3)))
 return {type:'FeatureCollection',name:'Tideline',coordinates:'local-m',synthetic:true,
    terrain:{bounds,heights},quay:-108,
    viewpoints:[{name:'Harbour steps',x:10,y:-28,z:19,d:230,az:.40,el:.41},
     {name:'Market quarter',x:-105,y:66,z:20,d:165,az:-.78,el:.5},
     {name:'Ridge walk',x:85,y:64,z:18,d:195,az:2.62,el:.45}],features}
}
