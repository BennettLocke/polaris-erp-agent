import { Button, type ButtonProps } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
export const styles = {center_seal:"15CM 中封泡袋", side_seal:"15CM 侧封泡袋"};
export type Style = keyof typeof styles;
export function Action(props:ButtonProps) {
  return <Button className="whitespace-nowrap shrink-0" {...props}/>;
}

export function Choice({label,value,items,change}:{
  label:string;value:string;items:[string,string][];change:(value:string)=>void
}) {
  return <Select value={value} onValueChange={change}>
    <SelectTrigger className="whitespace-nowrap shrink-0" aria-label={label}><SelectValue/></SelectTrigger>
    <SelectContent>{items.map(([id,text])=><SelectItem key={id} value={id}>{text}</SelectItem>)}</SelectContent>
  </Select>;
}
export const money = (n:number) => "¥" + n.toLocaleString("zh-CN", {minimumFractionDigits:2, maximumFractionDigits:6});
