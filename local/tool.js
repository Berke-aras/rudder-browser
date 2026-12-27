export const tool={
  name:'dumen',
  description:'Demo: start [public|amount|currency|both] once | open J R [ref] | finish J R | list [cursor] | peek J [R] | act J R recipe | yield/cancel J R | wait/ready J R [s] | result J [R [s]]. J=job R=rev. On login wait via result. No polling.',
  inputSchema:{type:'object',additionalProperties:false,required:['args'],properties:{
    args:{type:'array',minItems:1,maxItems:4,items:{type:'string',maxLength:36}}
  }}
}
