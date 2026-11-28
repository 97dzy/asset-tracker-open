// Samples THIS page only while input/animation is active. Not OS refresh rate or
// a claim of GPU-presented frames. Include the event-to-first-rAF stall.
export function createFrameMeter({requestFrame,cancelFrame,onSample,now=()=>performance.now(),windowMs=500}) {
  let id=null,running=false,until=0,start=0,last=0,frames=0,worst=0,stalls=0;
  const emit=active=>{
    const duration=last-start;
    if(frames&&duration>0)onSample({fps:Math.round(frames*1000/duration),worstFrameMs:Math.round(worst),stalls,durationMs:Math.round(duration),active});
  };
  const tick=time=>{
    id=null;if(!running)return;
    const delta=Math.max(0,time-last);last=time;frames++;worst=Math.max(worst,delta);if(delta>50)stalls++;
    if(time>=until){running=false;emit(false);return;}
    if(time-start>=windowMs){emit(true);start=time;frames=0;worst=0;stalls=0;}
    id=requestFrame(tick);
  };
  const activity=(duration=300,time=now())=>{
    if(!Number.isFinite(time))return;
    until=Math.max(running?until:time,time+Math.min(2000,Math.max(100,Number(duration)||300)));
    if(running)return;
    running=true;start=last=time;frames=0;worst=0;stalls=0;id=requestFrame(tick);
  };
  return {activity,start:activity,stop(){running=false;if(id!==null)cancelFrame(id);id=null;onSample(null);}};
}
