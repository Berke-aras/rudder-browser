// Rows of 32 pixels. One bitmap bit per block followed by changed BGRA blocks.
// Absolute colors keep the client from accumulating rounding errors.
const bytes=1024*768*4
const block=128
const header=bytes/block/8
export function pack(pixels,last){
  if(pixels.length!==bytes||last&&last.length!==bytes)throw Error('frame_size')
  const output=new Uint8Array(header+bytes)
  let n=header
  for(let i=0;i<bytes;i+=block){
    if(last){
      let j=i
      while(j<i+block&&pixels[j]===last[j])j++
      if(j===i+block)continue
    }
    const index=i/block
    output[index>>3]|=1<<(index&7)
    output.set(pixels.subarray(i,i+block),n)
    n+=block
  }
  return output.subarray(0,n)
}
export const maxFrame=bytes+header
export function applyFrame(data,input,first){
  if(data.length!==bytes||input.length<header||input.length>maxFrame||
    (first&&input.length!==maxFrame))throw Error('frame_size')
  let n=header
  for(let i=0;i<bytes;i+=block){
    const index=i/block
    if(!(input[index>>3]&(1<<(index&7))))continue
    if(n+block>input.length)throw Error('frame_truncated')
    for(let j=i;j<i+block;j+=4,n+=4){
      data[j]=input[n+2]
      data[j+1]=input[n+1]
      data[j+2]=input[n]
      data[j+3]=255
    }
  }
  if(n!==input.length)throw Error('frame_extra')
}

// Indexed BGRA blocks before gzip. Zero encodes a literal BGR, 1..255 point
// to colors seen in this packet. X11 padding is ignored. No cross-frame palette.
const slot=(b,g,r)=>1+(b*3+g*5+r*7)%255
export function indexColors(raw){
  const out=new Uint8Array(raw.length)
  out.set(raw.subarray(0,header))
  const palette=new Int32Array(256).fill(-1)
  let n=header
  for(let i=header;i<raw.length;i+=4){
    const b=raw[i],g=raw[i+1],r=raw[i+2]
    const color=b|(g<<8)|(r<<16),key=slot(b,g,r)
    if(palette[key]===color)out[n++]=key
    else{
      palette[key]=color
      out[n++]=0
      out[n++]=b
      out[n++]=g
      out[n++]=r
    }
  }
  return out.subarray(0,n)
}
export function unindex(input,out){
  if(input.length<header||input.length>maxFrame||out.length!==maxFrame)throw Error('frame_size')
  const palette=new Int32Array(256).fill(-1)
  out.set(input.subarray(0,header))
  let n=header
  for(let i=header;i<input.length;){
    if(n+4>maxFrame)throw Error('frame_size')
    const key=input[i++]
    let color=palette[key]
    if(key===0){
      if(i+3>input.length)throw Error('frame_truncated')
      const b=input[i++],g=input[i++],r=input[i++]
      color=b|(g<<8)|(r<<16)
      palette[slot(b,g,r)]=color
    }
    if(color===-1)throw Error('unknown_color')
    out[n++]=color
    out[n++]=color>>8
    out[n++]=color>>16
    out[n++]=0
  }
  return out.subarray(0,n)
}
