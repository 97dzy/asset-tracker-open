import {searchCandidates} from './instrument-catalog.js?v=allocation-rank-20261115-1';
let serial=0;
const labels={CRYPTO:'加密',INDEX:'指数',CN_FUND:'基金',CN_STOCK:'A股',US_STOCK:'美股',HK_STOCK:'港股'};
export function attachInstrumentSearch(input,{api,market=()=>'',local=()=>[],allowedMarkets,onPick}={}){
 if(!input)return {destroy(){}};
 if(!document.querySelector('[data-instrument-search-style]')){const link=document.createElement('link');link.rel='stylesheet';link.href='./instrument-search.css?v=1';link.dataset.instrumentSearchStyle='';document.head.append(link);}
 const host=document.createElement('div');host.className='instrument-search';input.parentNode.insertBefore(host,input);host.append(input);
 const list=document.createElement('div');list.className='instrument-options';list.id='instrument-options-'+(++serial);list.setAttribute('role','listbox');list.setAttribute('aria-label','标的候选');list.hidden=true;host.append(list);
 const note=document.createElement('small');note.className='instrument-search-note';note.setAttribute('role','status');host.append(note);
 const old={};for(const key of ['role','aria-autocomplete','aria-controls','aria-expanded','autocomplete'])old[key]=input.getAttribute(key);
 input.setAttribute('role','combobox');input.setAttribute('aria-autocomplete','list');input.setAttribute('aria-controls',list.id);input.setAttribute('aria-expanded','false');input.autocomplete='off';
 let closed=false,composing=false,pointerDown=false,timer,abort,seq=0,rows=[],active=-1;
 const hide=()=>{list.hidden=true;input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');};
 const cancel=()=>{clearTimeout(timer);abort?.abort();seq++;};
 const select=i=>{const item=rows[i];if(closed||!item)return;cancel();input.value=item.symbol;hide();note.textContent='已选择 '+item.name;onPick?.(item);};
 const activate=i=>{active=i;[...list.children].forEach((node,index)=>node.setAttribute('aria-selected',String(index===active)));if(rows[active])input.setAttribute('aria-activedescendant',list.id+'-'+active);};
 const paint=(items,message='')=>{if(closed||!input.isConnected)return;const previous=rows[active],index=previous?items.findIndex(item=>item.market===previous.market&&item.symbol===previous.symbol):-1;rows=items;list.replaceChildren();items.forEach((item,index)=>{const button=document.createElement('button');button.type='button';button.id=list.id+'-'+index;button.setAttribute('role','option');button.tabIndex=-1;
   const name=document.createElement('span'),code=document.createElement('small');name.textContent=item.name;code.textContent=`${item.symbol} · ${labels[item.market]||item.market}`;button.append(name,code);button.addEventListener('click',()=>select(index));list.append(button);});
   list.hidden=!items.length;input.setAttribute('aria-expanded',String(!!items.length));activate(items.length?Math.max(0,index):-1);note.textContent=message;
 };
 const search=()=>{if(closed||!input.isConnected)return;cancel();const query=input.value.trim(),preferredMarket=market(),id=seq;
   if(!query){hide();note.textContent='输入名称、简称或代码，例如 比特币 / 纳指 / 茅台';return;}
   const options={preferredMarket,local:local(),allowedMarkets},matches=searchCandidates(query,options);paint(matches,query.length>=2&&api&&!matches.length?'正在搜索…':'');
   if(query.length<2||!api)return;
   timer=setTimeout(async()=>{abort=new AbortController();const request=abort,timeout=setTimeout(()=>request.abort(),4500);
    const searchMarket=/[^\x00-\x7F]/.test(query)?'':preferredMarket;
    try{const result=await api(`/api/search?q=${encodeURIComponent(query.slice(0,80))}&market=${encodeURIComponent(searchMarket)}`,{signal:request.signal});
      if(closed||request.signal.aborted||id!==seq||input.value.trim()!==query||market()!==preferredMarket||!host.contains(document.activeElement))return;
      const items=searchCandidates(query,{...options,extra:result.results||[]});paint(items,items.length?'':'暂无匹配，可换关键词或直接填写准确代码');
    }catch{if(!closed&&id===seq&&host.contains(document.activeElement))note.textContent=rows.length?'网络搜索暂不可用，以上为本地匹配':'网络搜索暂不可用，可继续填写准确代码';}
    finally{clearTimeout(timeout);}
   },220);
 };
 const onInput=()=>{if(!composing)search();},onStart=()=>{composing=true;cancel();},onEnd=()=>{composing=false;search();};
 const onKey=e=>{pointerDown=false;if(composing||e.isComposing)return;if(e.key==='Tab'){cancel();hide();return;}if(e.key==='Escape'&&!list.hidden){e.preventDefault();e.stopPropagation();cancel();hide();return;}
  if(list.hidden||!rows.length)return;
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();activate((active+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length);list.children[active]?.scrollIntoView({block:'nearest'});}
  if(e.key==='Enter'&&active>=0){e.preventDefault();select(active);}
 };
 // Do not collapse an in-flow list during mousedown: a centred dialog would
 // move the intended button away before mouseup, losing the user's click.
 const onPointer=()=>{pointerDown=true;};
 const onOutsideClick=e=>{pointerDown=false;if(!host.contains(e.target)){cancel();hide();}};
 const onBlur=e=>{if(!host.contains(e.relatedTarget)){cancel();if(!pointerDown)hide();}};
 input.addEventListener('input',onInput);input.addEventListener('focus',search);input.addEventListener('compositionstart',onStart);input.addEventListener('compositionend',onEnd);input.addEventListener('keydown',onKey);host.addEventListener('focusout',onBlur);
 document.addEventListener('pointerdown',onPointer,true);document.addEventListener('click',onOutsideClick,true);
 if(document.activeElement===input)search();
 return {refresh:search,destroy(){if(closed)return;closed=true;cancel();input.removeEventListener('input',onInput);input.removeEventListener('focus',search);input.removeEventListener('compositionstart',onStart);input.removeEventListener('compositionend',onEnd);input.removeEventListener('keydown',onKey);host.removeEventListener('focusout',onBlur);document.removeEventListener('pointerdown',onPointer,true);document.removeEventListener('click',onOutsideClick,true);for(const [key,value]of Object.entries(old))value==null?input.removeAttribute(key):input.setAttribute(key,value);input.removeAttribute('aria-activedescendant');if(host.parentNode){host.before(input);host.remove();}}};
}
