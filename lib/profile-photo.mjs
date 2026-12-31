// Offline side elevation from decoded RGB(A). Pixel coordinates start at
// the top left. The first and last guide rows locate the apex and ground.
// No camera calibration is assumed. Widths describe the projected envelope.
const finite=Number.isFinite
const round=x=>Math.round(x*1e6)/1e6
const median=a=>{a.sort((x,y)=>x-y);const m=a.length>>1;return a.length%2?a[m]:(a[m]+a[m-1])/2}
function interpolate(rows,y,column=1){
 let i=1
 while(i<rows.length-1&&rows[i][0]<y)i++
 const a=rows[i-1],b=rows[i]
 return a[column]+(b[column]-a[column])*(y-a[0])/(b[0]-a[0])
}
export function profileFromPhoto({width,height,data,channels=3,guides,fractions,
  search=.075,symmetric=false,minContrast=14,minimumCoverage=.65}={}){
 if(![width,height].every(v=>Number.isInteger(v)&&v>=16&&v<=24000)||
    ![3,4].includes(channels)||!(data instanceof Uint8Array||data instanceof Uint8ClampedArray)||
    data.length!==width*height*channels)throw Error('Supply decoded RGB or RGBA pixels')
 if(!Array.isArray(guides)||guides.length<2||guides.length>40||guides.some((p,i)=>
   !Array.isArray(p)||p.length!==3||!p.every(finite)||p[0]<0||p[0]>=height||
   p[1]<0||p[1]>p[2]||p[2]>=width||i&&p[0]<=guides[i-1][0]))throw Error('Use top-to-bottom [row, left, right] guides')
 const top=guides[0][0],bottom=guides.at(-1)[0],span=bottom-top
 const breadth=Math.max(...guides.map(p=>p[2]-p[1]))
 if(span<32||breadth<12)throw Error('Subject is too small')
 if(!Array.isArray(fractions)||!fractions.length||fractions.length>500||fractions.some((f,i)=>
    !finite(f)||f<0||f>1||i&&f<=fractions[i-1]))throw Error('Choose increasing fractions from base to top')
 if(typeof symmetric!=='boolean'||!(finite(search)&&search>.005&&search<=.35&&finite(minContrast)&&minContrast>0&&minContrast<=255&&
     finite(minimumCoverage)&&minimumCoverage>0&&minimumCoverage<=1))throw Error('Invalid extraction settings')
 const radius=Math.ceil(breadth*search),step=Math.ceil(span/1400)
 const delta=Math.max(1,Math.round(breadth/270))
 const rows=Array.from({length:Math.ceil(span/step)+1},(_,i)=>Math.round(Math.min(bottom,top+i*step)))
 if(rows.at(-1)===rows.at(-2))rows.pop()
 if(rows.length*radius>1500000)throw Error('Crop or downscale before tracing')
 // RGB distance at a pair of neighbouring samples. Comparing at two
 // scales avoids relying on a fixed colour or a particular sky brightness.
 function difference(i,j){
   return Math.max(Math.abs(data[i]-data[j]),Math.abs(data[i+1]-data[j+1]),Math.abs(data[i+2]-data[j+2]))
 }
 function contrast(x,y,sign){
   let raw=0,score=0,n=0
   const offset=delta*channels*sign
   for(let r=y-1;r<=y+1;r++){
     if(r<0||r>=height)continue
     const i=(r*width+x)*channels
     const d=.7*difference(i-offset,i+offset)+.3*difference(i-2*offset,i+2*offset)
     const outer=difference(i+offset,i+3*offset)
     raw+=d
     score+=Math.min(1,d/65)-Math.min(.48,outer/135)
     n++
   }
   return [raw/n,score/n]
 }
 // Dynamic programming follows continuous contours, bridging short, weak
 // runs rather than interpreting every bright window mullion as the edge.
 function trace(side){
   const sign=side===1?-1:1
   const states=[]
   let prev
   for(const y of rows){
     const left=interpolate(guides,y,1),right=interpolate(guides,y,2),axis=(left+right)/2
     const expected=side===1?left:right
     const lo=Math.ceil(Math.max(3*delta,expected-radius,side===1?0:axis-1))
     const hi=Math.floor(Math.min(width-1-3*delta,expected+radius,side===1?axis+1:width))
     if(hi<lo)throw Error('Leave a background margin around the target')
     const n=hi-lo+1,back=new Int32Array(n),scores=new Float64Array(n)
     for(let x=lo;x<=hi;x++){
       let [,edge]=contrast(x,y,sign)
       if(symmetric){
         const mirror=Math.round(2*axis-x)
         const margin=Math.max(1,Math.round(breadth*.003))
         let partner=-1
         for(let k=mirror-margin;k<=mirror+margin;k++){
           if(k<3*delta||k>=width-3*delta)continue
           partner=Math.max(partner,contrast(k,y,-sign)[1]-.11*Math.abs(k-mirror)/margin)
         }
         edge=(edge+.8*partner)*.55
       }
       const deviation=(x-expected)/radius
       let best=0
       if(prev){
         best=-Infinity
         const move=Math.ceil((y-prev.y)*.9)+1
         for(let k=Math.max(prev.lo,x-move);k<=Math.min(prev.hi,x+move);k++){
           const gain=prev.scores[k-prev.lo]-.45*Math.abs(x-k)/step-.14*((x-k)/step)**2
           if(gain>best){best=gain;back[x-lo]=k}
         }
       }
       scores[x-lo]=best+edge+.24*sign*deviation-.18*deviation*deviation
     }
     states.push({lo,back})
     prev={lo,hi,y,scores}
   }
   const peak=Math.max(...prev.scores)
   if(!finite(peak))throw Error('No continuous contour inside the guides')
   let x=prev.lo+prev.scores.indexOf(peak)
   const out=[]
   for(let i=rows.length-1;i>=0;i--){
     if(!Number.isFinite(x))throw Error('No continuous contour inside the guides')
     const y=rows[i],{lo,back}=states[i]
     out[i]=[x,contrast(x,y,sign)[0]]
     x=back[x-lo]
   }
   return out
 }
 const left=trace(1),right=trace(2)
 const samples=rows.map((y,i)=>{
   const l=left[i],r=right[i]
   return {y,left:l[0],right:r[0],width:r[0]-l[0],strength:Math.min(l[1],r[1])}
 })
 const active=s=>s.width>0&&s.strength>=minContrast
 const good=samples.filter(active)
 const coverage=good.length/rows.length
 if(coverage<minimumCoverage||good.length<6)throw Error('Insufficient two-sided edge contrast')
 const window=Math.max(step*2,span*.003)
 const windows=y=>samples.filter(s=>Math.abs(s.y-y)<=window)
 // The peak of a local median suppresses isolated, over-wide contour spikes.
 const maximum=Math.max(...good.map(s=>median(windows(s.y).filter(active).map(t=>t.width))))
 const sections=fractions.map(f=>{
   const y=bottom-f*span,band=windows(y),hits=band.filter(active)
   const valid=hits.length>=Math.ceil(band.length/2)
   const widthPx=valid?median(hits.map(s=>s.width)):null
   return {fraction:f,y:round(y),leftPx:valid?median(hits.map(s=>s.left)):null,
      rightPx:valid?median(hits.map(s=>s.right)):null,widthPx,
      support:round(hits.length/band.length),widthFraction:valid?round(Math.min(1,widthPx/maximum)):null}
 })
 return {widthBaseline:'max',peakWidthPx:maximum,coverage:round(coverage),sampledRows:rows.length,sections,
   profile:sections.filter(s=>s.widthFraction!=null).map(s=>[s.fraction,s.widthFraction])}
}
export function compareProfiles(reference,heldOut){
 for(const rows of [reference,heldOut])if(!Array.isArray(rows)||rows.length<2||rows.some((p,i)=>
    !Array.isArray(p)||p.length!==2||!p.every(n=>finite(n)&&n>=0&&n<=1)||i&&p[0]<=rows[i-1][0]))
   throw Error('Provide increasing normalized [height, width] pairs')
 const values=heldOut.filter(([f])=>f>=reference[0][0]&&f<=reference.at(-1)[0]).map(([f,w])=>{
   const expected=interpolate(reference,f)
   return {fraction:f,expected:round(expected),observed:w,residual:round(expected-w)}
 })
 if(!values.length)throw Error('Profiles have no comparable levels')
 const errors=values.map(v=>Math.abs(v.residual))
 return {count:values.length,meanAbsolute:round(errors.reduce((a,b)=>a+b,0)/errors.length),
   medianAbsolute:round(median(errors)),maxAbsolute:Math.max(...errors),values}
}

// Intersect an isolated triangle mesh's projected silhouette with fixed
// image rows. Positions are in the coordinate frame of the clip matrix.
// Camera must see the entire object in front of its near plane.
export function meshSections({width,height,matrix,meshes,rows}={}){
 const vector=x=>Array.isArray(x)||(ArrayBuffer.isView(x)&&!(x instanceof DataView))
 if(![width,height].every(n=>Number.isSafeInteger(n)&&n>0)||!vector(matrix)||matrix.length!==16||
    !matrix.every(finite)||!Array.isArray(meshes)||!meshes.length)throw Error('Supply image size, clip matrix and meshes')
 if(!Array.isArray(rows)||!rows.length||rows.length>1024||rows.some(y=>!finite(y)||y<0||y>=height))throw Error('Invalid image rows')
 const line=rows.map((y,index)=>({index,y,left:Infinity,right:-Infinity})).sort((a,b)=>a.y-b.y)
 const m=matrix
 for(const {positions,indices} of meshes){
   if(!vector(positions)||!positions.length||positions.length%3||!positions.every(finite))throw Error('Invalid mesh positions')
   const n=positions.length/3
   if(indices!=null?(!vector(indices)||!indices.length||indices.length%3||
     !indices.every(i=>Number.isInteger(i)&&i>=0&&i<n)):n%3)throw Error('Invalid triangles')
   const sx=new Float64Array(n),sy=new Float64Array(n)
   for(let i=0;i<n;i++){
     const x=positions[i*3],y=positions[i*3+1],z=positions[i*3+2]
     const w=m[3]*x+m[7]*y+m[11]*z+m[15],d=m[2]*x+m[6]*y+m[10]*z+m[14]
     if(!(w>0)||d< -w||d>w)throw Error('Use meshes entirely within the camera depth range')
     sx[i]=width*.5*(1+(m[0]*x+m[4]*y+m[8]*z+m[12])/w)
     sy[i]=height*.5*(1-(m[1]*x+m[5]*y+m[9]*z+m[13])/w)
     if(!finite(sx[i])||!finite(sy[i]))throw Error('Projection overflow')
   }
   function cross(i,j){
     if(sy[i]>sy[j]){const k=i;i=j;j=k}
     const a=sy[i],b=sy[j]
     if(b<line[0].y||a>line.at(-1).y)return
     let lo=0,hi=line.length
     while(lo<hi){const k=(lo+hi)>>1;if(line[k].y<a)lo=k+1;else hi=k}
     for(let k=lo;k<line.length&&line[k].y<=b;k++){
       const r=line[k]
       const v=a===b?sx[i]:sx[i]+(sx[j]-sx[i])*(r.y-a)/(b-a)
       r.left=Math.min(r.left,v,a===b?sx[j]:v)
       r.right=Math.max(r.right,v,a===b?sx[j]:v)
     }
   }
   for(let k=0;k<(indices?.length??n);k+=3){
     const a=indices?.[k]??k,b=indices?.[k+1]??k+1,c=indices?.[k+2]??k+2
     cross(a,b);cross(b,c);cross(c,a)
   }
 }
 return line.sort((a,b)=>a.index-b.index).map(({y,left,right})=>left<=right?
    {y,leftPx:round(left),rightPx:round(right),widthPx:round(right-left),clipped:left<0||right>width}:
    {y,leftPx:null,rightPx:null,widthPx:null,clipped:false})
}
