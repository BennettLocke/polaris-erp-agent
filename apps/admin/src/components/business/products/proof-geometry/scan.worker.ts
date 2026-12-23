import {inspectGeometry} from "./inspect";

self.onmessage=async({data}:MessageEvent<File>)=>{
  try {postMessage(await inspectGeometry(await data.arrayBuffer(),[]));}
  catch {postMessage(null);}
};
