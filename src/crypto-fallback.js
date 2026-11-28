// Primary gets a short head start, but a hung source never blocks its backups.
// Only the winning result is consumed. Timers are cleared, rejections handled.
export function hedgedSources(sources,accept,{delay=250,timeout=7500}={}) {
  return new Promise((resolve,reject)=>{
    let done=false,settled=0;const timers=[],started=new Set(),errors=[];
    const finish=(value,error)=>{if(done)return;done=true;timers.forEach(clearTimeout);error?reject(error):resolve(value);};
    const launch=i=>{
      if(done||i>=sources.length||started.has(i))return;started.add(i);
      Promise.resolve().then(sources[i]).then(value=>{
        if(done)return;
        if(accept(value)){finish(value);return;}
        throw Error('返回数据不完整');
      }).catch(error=>{if(!done){errors.push(String(error.message));launch(i+1);}}).finally(()=>{
        settled++;if(!done&&settled===sources.length)finish(null,Error(`行情源暂不可用：${errors.join('；')}`));
      });
    };
    if(!sources.length){finish(null,Error('无可用行情源'));return;}
    timers.push(setTimeout(()=>finish(null,Error('行情源请求超时')),timeout));
    for(let i=1;i<sources.length;i++)timers.push(setTimeout(()=>launch(i),delay*i));
    launch(0);
  });
}
