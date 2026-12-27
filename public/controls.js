// Common allowlist for the phone, the panel, the inner viewer and the guest.
export const keys=['Tab','Return','space','BackSpace','Left','Right','Up','Down','Home','End','Page_Up','Page_Down','Escape',...'0123456789']
const point=(a,b)=>/^\d{1,4}$/.test(a)&&/^\d{1,3}$/.test(b)&&+a<1024&&+b<768
export function validText(value){
  return typeof value==='string'&&/^[a-zA-Z0-9çğıöşüÇĞİÖŞÜ .,?!@_+()-]{1,40}$/.test(value)
}
export function validInput(value){
  if(typeof value!=='string'||value.length>64)return false
  const [cmd,a,b,c,d,...rest]=value.split('/')
  if(cmd==='key')return b===undefined&&keys.includes(a)
  if(cmd==='text')return b===undefined&&validText(a)
  if(cmd==='point'||cmd==='right')return c===undefined&&point(a,b)
  if(cmd==='scroll')return d===undefined&&point(a,b)&&['up','down'].includes(c)
  return cmd==='drag'&&!rest.length&&point(a,b)&&point(c,d)
}
