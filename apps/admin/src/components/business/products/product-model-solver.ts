import { differenceCiede2000 } from "culori";
import { rgb, hex, type RGB } from "./product-model-sampling";

const delta=differenceCiede2000();
const dot=(a:RGB,b:RGB)=>a.reduce((v,x,i)=>v+x*b[i],0);

// Damped least squares. Quantization and clipped channels can make J singular.
function direction(columns:RGB[], residual:RGB):RGB {
  const system=columns.map((col,i)=>[
    ...columns.map((other,j)=>dot(col,other)+(i===j ? .0025 : 0)),dot(col,residual)
  ]);
  for(let i=0;i<3;i++){
    const pivot=system[i][i];
    for(let k=i;k<4;k++)system[i][k]/=pivot;
    for(let j=0;j<3;j++)if(j!==i){
      const factor=system[j][i];
      for(let k=i;k<4;k++)system[j][k]-=factor*system[i][k];
    }
  }
  return system.map(row=>row[3]) as RGB;
}

export function optimize(target:string,read:(value:string)=>string,original?:string){
  const goal=rgb(target);
  const cache=new Map<string,{value:string;seen:string;error:number}>();
  function test(value:string){
    const known=cache.get(value);
    if(known)return known;
    const seen=read(value);
    const attempt={value,seen,error:delta(target,seen)};
    cache.set(value,attempt);
    return attempt;
  }
  const baseline=original && /^#[0-9a-f]{6}$/i.test(original)?test(original.toUpperCase()):undefined;
  let best=baseline??test(target);
  function consider(value:string){
    const next=test(value);
    if(next.error>=best.error)return false;
    best=next;
    return true;
  }
  consider(target);
  for(let i=0;i<8 && best.error>.15;i++){
    const start=best, base=rgb(start.value), seen=rgb(start.seen);
    const residual=goal.map((v,k)=>v-seen[k]) as RGB;
    const search=(step:RGB)=>{
      for(const scale of [1,.5,.25,.125]){
        if(consider(hex(base.map((v,k)=>v+scale*step[k]) as RGB)))return true;
      }
      return false;
    };
    if(i===0 && search(residual.map(v=>.9*v) as RGB))continue;
    const columns=base.map((v,k)=>{
      const step=(v>220?-1:1)*(best.error>3?24:8);
      const probe=base.slice() as RGB;
      probe[k]+=step;
      const output=rgb(test(hex(probe)).seen);
      return output.map((x,j)=>(x-seen[j])/step) as RGB;
    });
    search(direction(columns,residual));
    // Every finite-difference probe is a real candidate too.
    for(const attempt of cache.values())if(attempt.error<best.error)best=attempt;
    if(start===best)break;
  }
  for(const step of [64,32,16,8,4,2,1]){
    if(best.error<=.15)break;
    if(best.error<2 && step>8)continue;
    for(const channel of [1,0,2]){
      const base=rgb(best.value);
      for(const sign of [-1,1])consider(hex(base.map((v,k)=>k===channel?v+step*sign:v) as RGB));
    }
  }
  return {...best,originalError:baseline?.error,limited:best.error>4};
}
