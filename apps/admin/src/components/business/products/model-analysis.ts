import type { ProductModelAsset } from "@/types";
import type { Candidate } from "./product-model-sampling";

// One bounded worker per queue. Unsupported browsers retain the normal upload / canvas path.
export function analyzer(signal:AbortSignal){
  signal.throwIfAborted();
  let worker:Worker;
  try {worker=new Worker(new URL("./model-analysis.worker.ts",import.meta.url),{type:"module"});}
  catch {return;}
  let pending:((v:null)=>void)|undefined;
  let closed=false;
  function close(){
    closed=true;
    worker.terminate();pending?.(null);signal.removeEventListener("abort",close);
  }
  signal.addEventListener("abort",close,{once:true});
  function run<T>(input:object){
    signal.throwIfAborted();
    return new Promise<T|null>(resolve=>{
      if(closed)return resolve(null);
      pending=resolve;
      worker.onmessage=e=>{pending=undefined;resolve(e.data);};
      worker.onerror=close;
      worker.postMessage(input);
    });
  }
  return {close, model:(file:File)=>run<ProductModelAsset>({file}),
    photo:(blob:Blob,name?:string)=>run<{tone:Candidate;data:ImageData;jpeg:string}>({blob,name})};
}
