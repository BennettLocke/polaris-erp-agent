export const makingGroups = [
  {name:"泡袋", codes:["pouch_hotstamp_small", "pouch_uv", "pouch_hotstamp_small_batch", "pouch_hotstamp_factory"]},
  {name:"包茶", codes:["tea_packing_machine", "tea_packing_manual"]},
  {name:"烫膜", codes:["shrink_wrap"]},
  {name:"提袋UV", codes:["bag_uv"]},
  {name:"标签", codes:["label_print"]}
] as const;

export function groupProjects<T extends {code:string}>(projects:T[]) {
  return makingGroups.map(({name,codes})=>({
    name,
    projects:codes.flatMap(code=>projects.filter(p=>p.code===code)),
    nested:codes.length>1
  }));
}
