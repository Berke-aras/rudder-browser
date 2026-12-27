// Fixed fixture purposes only. Never display free-form text from a model.
export function validScope(fields,reason){
  return ['amount','currency','both'].includes(fields)&&
    ['login','otp','challenge','unsupported','user'].includes(reason)
}
export function permits(fields,selection){
  return ['amount','currency','amount,currency'].includes(selection)&&
    (fields==='both'||fields===selection)
}
