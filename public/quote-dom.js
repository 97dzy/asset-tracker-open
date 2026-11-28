// Quote ticks update existing DOM, not the entire page. Keep live chart/form
// islands mounted so cached mini-plots never flash their loading placeholder.
export function patchQuoteDom(current,next,{updateTrends=false}={}) {
  const preserve='[data-market-events-host],[data-integrations-host],[data-wallet-brief-host],#wallet-host,[data-market-brief-host],#market-host,#advice-host,.sheet,.sheet-mask,[data-terminal-fps]';
  const patch=(old,fresh)=>{
    if(old.nodeType!==fresh.nodeType||old.nodeName!==fresh.nodeName){old.replaceWith(fresh.cloneNode(true));return;}
    if(old.nodeType===3||old.nodeType===8){if(old.nodeValue!==fresh.nodeValue)old.nodeValue=fresh.nodeValue;return;}
    if(old.nodeType===1){
      if(old.id!==fresh.id){old.replaceWith(fresh.cloneNode(true));return;}
      if(old.matches('[data-holding-mini]')){
        if(old.dataset.market!==fresh.dataset.market||old.dataset.symbol!==fresh.dataset.symbol)old.replaceWith(fresh.cloneNode(true));
        return;
      }
      if(old.matches('.tl-mini-grid')&&fresh.matches('.tl-mini-grid')){
        const oldCards=[...old.children],newCards=[...fresh.children];
        if([...oldCards,...newCards].every(node=>node.matches('.tl-mini-card[data-id]'))){
          const cards=new Map(oldCards.map(node=>[node.dataset.id,node]));
          const focused=old.ownerDocument.activeElement;
          newCards.forEach((node,index)=>{
            const existing=cards.get(node.dataset.id);
            const card=existing||node.cloneNode(true);
            if(card!==old.children[index])old.insertBefore(card,old.children[index]||null);
            if(existing){patch(card,node);cards.delete(node.dataset.id);}
          });
          for(const card of cards.values())card.remove();
          if(old.contains(focused)&&old.ownerDocument.activeElement!==focused)focused.focus({preventScroll:true});
          return;
        }
      }
      if(old.matches(preserve))return;
      if(old.matches('[data-terminal-trends]')){
        if(updateTrends)old.replaceWith(fresh.cloneNode(true));return;
      }
      for(const attr of [...old.attributes])if(!fresh.hasAttribute(attr.name)&&attr.name!=='data-bound')old.removeAttribute(attr.name);
      for(const attr of [...fresh.attributes])if(old.getAttribute(attr.name)!==attr.value)old.setAttribute(attr.name,attr.value);
    }
    const before=[...old.childNodes],after=[...fresh.childNodes];
    for(let i=0;i<Math.max(before.length,after.length);i++){
      if(!after[i])before[i].remove();else if(!before[i])old.appendChild(after[i].cloneNode(true));else patch(before[i],after[i]);
    }
  };
  const before=[...current.childNodes],after=[...next.childNodes];
  for(let i=0;i<Math.max(before.length,after.length);i++){
    if(!after[i])before[i].remove();else if(!before[i])current.appendChild(after[i].cloneNode(true));else patch(before[i],after[i]);
  }
}
