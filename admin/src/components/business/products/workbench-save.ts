import {request} from "@/api";
import type {ProductModelConfig} from "@/types";
import type {Settings} from "./workbench-layout";

export type Snapshot = {proof:Settings;config:ProductModelConfig|null;skuKeys:string[]};
export type Changes = Partial<Omit<Settings,"assetId"|"spuId"|"sha256"|"revision">>;

const path=(id:number)=>"/api/product/models/"+id+"/workbench";
export const loadWorkbench=(id:number,signal?:AbortSignal)=>
  request<Snapshot>(path(id),{signal,cache:"no-store"});

// JSON keys may come back in a different order from the database.
function canonical(value:unknown):string {
  return JSON.stringify(value,(_,v)=>v && typeof v==="object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
}

export async function persistWorkbench(base:Snapshot,patch:Changes,config?:ProductModelConfig) {
  const {assetId,spuId,revision,sha256}=base.proof;
  const body={assetId,spuId,revision,sha256,...patch,
    ...(config?{config,previousConfig:base.config,skuKeys:base.skuKeys}:{})};
  const saved=await request<Snapshot>(path(assetId),{method:"POST",body:JSON.stringify(body)});
  const fresh=await loadWorkbench(assetId).catch(()=>{
    throw Error("保存后未能回读，请重新打开商品核对。当前修改已保留");
  });
  if(canonical(saved.proof)!==canonical(fresh.proof) ||
     canonical({...base.proof,...patch,revision:saved.proof.revision})!==canonical(fresh.proof) ||
     (config && (!fresh.config || canonical(saved.config)!==canonical(fresh.config)))){
    throw Error("回读结果与保存内容不一致，请重新打开商品核对");
  }
  // Saving a bag must not move the optimistic lock of a palette still being edited.
  return config ? fresh : {...base,proof:fresh.proof};
}
