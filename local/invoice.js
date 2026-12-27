// No free text or implicit type conversions across the panel/agent boundary.
export function invoice(value,partial=false){
  if(!value||typeof value!=='object'||Array.isArray(value))return
  const keys=Object.keys(value)
  if(!keys.length||keys.some(k=>k!=='amount'&&k!=='currency'))return
  if(!partial&&keys.length!==2)return
  const result={}
  if(keys.includes('amount')){
    if(typeof value.amount!=='string'||!/^(?:0|[1-9]\d{0,8})\.\d{2}$/.test(value.amount))return
    result.amount=value.amount
  }
  if(keys.includes('currency')){
    if(value.currency!=='TRY')return
    result.currency=value.currency
  }
  return result
}
