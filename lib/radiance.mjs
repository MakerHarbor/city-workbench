// Radiance RGBE, literal runs of up to 128 samples per channel.
export function packEnvironment({w,h,rgbe}){
 const pixels=Buffer.from(rgbe,'base64')
 if(!Number.isInteger(w)||w<8||w>4096||h!==w/2||pixels.length!==w*h*4)throw Error('Invalid RGBE probe')
 const prefix=Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y '+h+' +X '+w+'\n')
 const b=Buffer.allocUnsafe(prefix.length+h*(4+4*(w+Math.ceil(w/128))))
 prefix.copy(b)
 let k=prefix.length,peak=0,x0=0,y0=0
 for(let y=0;y<h;y++){
  b[k++]=2;b[k++]=2;b[k++]=w>>8;b[k++]=w&255
  for(let c=0;c<4;c++)for(let x=0;x<w;x++){
   if(x%128===0)b[k++]=Math.min(128,w-x)
   const i=(y*w+x)*4
   b[k++]=pixels[i+c]
   if(c===3){
    const l=(pixels[i]*.2126+pixels[i+1]*.7152+pixels[i+2]*.0722)*2**(pixels[i+3]-136)
    if(l>peak){peak=l;x0=x;y0=y}
   }
  }
 }
 if(k!==b.length||peak<.001||peak>100000)throw Error('Invalid probe luminance')
 const a=(.5-(x0+.5)/w)*Math.PI*2,t=(.5-(y0+.5)/h)*Math.PI
 return {data:b,peak,brightest:[Math.cos(t)*Math.cos(a),Math.sin(t),-Math.cos(t)*Math.sin(a)]}
}
