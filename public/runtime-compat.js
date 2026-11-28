// Loaded before app modules, including their transitive dependencies. No network.
(function(g){
  if(!Array.prototype.at)Object.defineProperty(Array.prototype,'at',{configurable:true,writable:true,value:function(index){var n=Math.trunc(Number(index)||0),length=this.length>>>0;n=n<0?length+n:n;return n<0||n>=length?undefined:this[n];}});
  if(!Object.hasOwn)Object.hasOwn=function(object,key){return Object.prototype.hasOwnProperty.call(object,key);};
  if(!Object.groupBy)Object.groupBy=function(values,select){var out=Object.create(null),i=0;for(var value of values){var key=select(value,i++);if(!Object.hasOwn(out,key))out[key]=[];out[key].push(value);}return out;};
  if(g.AbortSignal&&!g.AbortSignal.timeout)g.AbortSignal.timeout=function(ms){
    var controller=new AbortController(),signal=controller.signal,reason;
    if(!('reason' in signal))Object.defineProperty(signal,'reason',{get:function(){return reason;}});
    var timer=setTimeout(function(){reason=new DOMException('请求超时','TimeoutError');controller.abort(reason);},Math.max(0,ms));
    signal.addEventListener('abort',function(){clearTimeout(timer);},{once:true});return signal;
  };
})(globalThis);
