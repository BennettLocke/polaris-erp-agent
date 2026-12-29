type PhotoStatus = {state?:string; hint?:string; error?:string; raw?:{颜色?:string; 框?:unknown}; verified?:boolean};
type TaskStatus = {status:string; data:{progress?:{done:number;total:number};photos:PhotoStatus[]}};

const states:Record<string,string> = {
  queued:"排队中", reading:"识别中", checking:"复核中", review:"待确认",
  failed:"已失败", publishing:"发布中", published:"已入库",
};

export function taskStatus({status,data}:TaskStatus) {
  const label = states[status] || status;
  if(status==="reading" || status==="checking"){
    const progress = data.progress;
    if(progress?.total)return label+" "+progress.done+"/"+progress.total;
    if(status==="reading")return label+" 0/"+data.photos.length;
  }
  return label;
}

export function photoStatus(status:string, photo:PhotoStatus) {
  if(status==="queued")return states.queued;
  if(photo.error)return (photo.state==="打开"?"复核失败":"识别失败")+" · "+photo.error;
  if(!photo.state)return states[status] || "未完成";
  const result=[photo.state,photo.hint || photo.raw?.颜色];
  if(status==="checking" && photo.raw?.框 && photo.verified===undefined)result.push("复核中");
  if(photo.verified===false)result.push("需核对");
  return result.filter(Boolean).join(" · ");
}

// A refresh after a mutation must read again, even if a pre-mutation GET is in flight.
export function taskPoller<T>(read:(signal:AbortSignal)=>Promise<T>, apply:(value:T)=>void, warn:(e:unknown)=>void){
  let timer:ReturnType<typeof setTimeout>;
  let active:Promise<void>|undefined;
  let controller:AbortController|undefined;
  let stopped=false;
  let again=false;
  function schedule(){
    timer=setTimeout(()=>{
      if(document.hidden)schedule();
      else void refresh();
    },3500);
  }
  async function poll(){
    do {
      again=false;
      controller=new AbortController();
      const timeout=setTimeout(()=>controller?.abort(),30000);
      try {
        const value=await read(controller.signal);
        if(!stopped && !again)apply(value);
      } catch(e) {
        if(!stopped && !again)warn(controller.signal.aborted ? new Error("刷新任务超时，正在重试") : e);
      } finally {
        clearTimeout(timeout);
      }
    } while(again && !stopped);
  }
  function refresh(afterChange=false):Promise<void>{
    if(stopped)return Promise.resolve();
    if(active){
      if(afterChange)again=true;
      return active;
    }
    clearTimeout(timer);
    active=poll().finally(()=>{
      active=undefined;
      if(!stopped)schedule();
    });
    return active;
  }
  return {refresh,stop(){
    stopped=true;
    clearTimeout(timer);
    controller?.abort();
  }};
}
