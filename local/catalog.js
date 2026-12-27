// The model only receives these reviewed labels and fixed-shape public data.
// Neither URLs nor selectors originate in the command or in page text.
export const pages={
  home:{links:[['Paketler','plans'],['Teslimat','delivery'],['Faturam','login']]},
  plans:{links:[['Başlangıç','basic'],['Geniş','plus'],['Ana sayfa','home']]},
  basic:{links:[['Paketler','plans'],['Doğrulama','challenge']],kind:'price'},
  plus:{links:[['Paketler','plans']],kind:'price'},
  delivery:{links:[['Ana sayfa','home']],kind:'days'},
  login:{links:[]},
  challenge:{links:[]}
}
export function target(page,ref){
  if(!Object.hasOwn(pages,page))return
  if(!ref)return page
  if(!/^r[1-3]$/.test(ref))return
  return pages[page].links[Number(ref[1])-1]?.[1]
}
export function publicView(page,value){
  if(!Object.hasOwn(pages,page)||page==='login'||page==='challenge')return
  const {links,kind}=pages[page]
  const result={page,links:links.map(([name],i)=>['r'+(i+1),name])}
  if(kind){
    if(typeof value!=='string')return
    if(kind==='price'&&!/^[1-9]\d{0,4}\.\d{2} TRY$/.test(value))return
    if(kind==='days'&&!/^[1-9]\d?$/.test(value))return
    result[kind]=value
  }
  return result
}
