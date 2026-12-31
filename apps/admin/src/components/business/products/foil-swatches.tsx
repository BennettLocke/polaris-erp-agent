import { useEffect, useState } from "react";
import { Check, Pencil, Plus, Power } from "lucide-react";
import { request } from "@/api";
import { Toolbar } from "@/components/layout/toolbar";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Action } from "./pouch-controls";
import "./foil-swatches.css";

const endpoint = "/api/making/foil-swatches";
const parameters = [
  ["metalness", "金属度"], ["roughness", "粗糙度"], ["clearcoat", "清漆"], ["holoIntensity", "镭射强度"],
] as const;
type Foil = Record<typeof parameters[number][0], number> & {
  code: string; name: string; baseHex: string; sortOrder: number; enabled: boolean;
};
const hex = /^#[0-9a-f]{6}$/i;
const initial: Foil = {
  name: "", code: "", baseHex: "#D4AF5A", // ui-color-allow: physical matte gold starting finish
  metalness: .88, roughness: .34, clearcoat: .15, holoIntensity: 0, sortOrder: 0, enabled: true,
};

function Preview({ item }: { item: Foil }) {
  const { baseHex, metalness, clearcoat, roughness, holoIntensity } = item;
  const shine = (1 - roughness) * (metalness + clearcoat) / 2;
  const light = `color-mix(in srgb, ${baseHex}, var(--sj-page) ${20 + 75 * shine}%)`;
  const dark = `color-mix(in srgb, ${baseHex}, var(--sj-foreground) ${15 + 35 * metalness}%)`;
  const background = `linear-gradient(120deg, ${dark}, ${baseHex} 18%, ${light} 35%, ${baseHex} 49%, ${dark} 62%, ${light} 85%, ${baseHex})`;
  return <span className="foil-preview" role="img" aria-label={item.name + "色样"} style={{background}}>
    {holoIntensity > 0 && <span style={{opacity:holoIntensity}}/>}
  </span>;
}

export function FoilForm({ item, busy, error, save, close }: {
  item?: Foil; busy: boolean; error: string; save: (value: Foil) => void; close: () => void;
}) {
  const [draft, setDraft] = useState(item ?? initial);
  const valid = hex.test(draft.baseHex) && draft.name.trim() && /^[a-z][a-z0-9_]{0,63}$/.test(draft.code)
    && parameters.every(([key]) => draft[key] >= 0 && draft[key] <= 1)
    && Number.isInteger(draft.sortOrder) && draft.sortOrder >= -2147483648 && draft.sortOrder <= 2147483647;
  return <form className="foil-form" onSubmit={e => {
    e.preventDefault();
    if (valid && !busy) save({...draft, name:draft.name.trim(), baseHex:draft.baseHex.toUpperCase()});
  }}>
    <Field><FieldLabel htmlFor="foil-name">名称</FieldLabel>
      <Input id="foil-name" required maxLength={64} value={draft.name}
        onChange={e=>setDraft({...draft,name:e.target.value})}/></Field>
    <Field><FieldLabel htmlFor="foil-code">编码</FieldLabel>
      <Input id="foil-code" required maxLength={64} pattern="[a-z][a-z0-9_]{0,63}" disabled={!!item}
        placeholder="小写字母开头" value={draft.code} onChange={e=>setDraft({...draft,code:e.target.value})}/></Field>
    <Field><FieldLabel htmlFor="foil-hex">底色</FieldLabel>
      <div className="foil-line">
        <Input type="color" aria-label="选择底色" value={hex.test(draft.baseHex) ? draft.baseHex : initial.baseHex}
          onChange={e=>setDraft({...draft,baseHex:e.target.value.toUpperCase()})}/>
        <Input id="foil-hex" required maxLength={7} pattern="#[0-9a-fA-F]{6}" value={draft.baseHex}
          onChange={e=>setDraft({...draft,baseHex:e.target.value})}/>
      </div></Field>
    <Field><FieldLabel htmlFor="foil-sort">排序</FieldLabel>
      <Input id="foil-sort" type="number" required step="1" value={Number.isNaN(draft.sortOrder) ? "" : draft.sortOrder}
        onChange={e=>setDraft({...draft,sortOrder:e.target.valueAsNumber})}/></Field>
    {parameters.map(([key,label])=><Field key={key}>
      <FieldLabel htmlFor={key}>{label}</FieldLabel>
      <Input id={key} type="number" min="0" max="1" step="any" required value={Number.isNaN(draft[key]) ? "" : draft[key]}
        onChange={e=>setDraft({...draft,[key]:e.target.valueAsNumber})}/>
    </Field>)}
    <Preview item={{...draft,baseHex:hex.test(draft.baseHex) ? draft.baseHex : initial.baseHex}}/>
    {error && <FieldError role="alert">{error}</FieldError>}
    <DialogFooter>
      <Action type="button" variant="outline" disabled={busy} onClick={close}>取消</Action>
      <Action type="submit" disabled={busy || !valid}><Check/>保存</Action>
    </DialogFooter>
  </form>;
}

export function FoilSwatches() {
  const [items, setItems] = useState<Foil[]>();
  const [edit, setEdit] = useState<Foil | "new">();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(()=>{
    request<Foil[]>(endpoint).then(setItems).catch(e=>setError(e.message));
  },[]);
  function open(item?: Foil | "new") {
    setError("");
    setEdit(item);
  }
  async function save(body: Foil | Pick<Foil,"enabled">, code?: string) {
    setBusy(true);
    setError("");
    try {
      setItems(await request<Foil[]>(code ? endpoint+"/"+code : endpoint,
        {method:code ? "PUT" : "POST",body:JSON.stringify(body)}));
      open();
    } catch(e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="foil-list">
    <Toolbar title="烫金箔色卡" actions={
      <Action disabled={!items || busy} onClick={()=>open("new")}><Plus/>新增金种</Action>
    }><small>礼盒、提袋、泡袋通用，肆界与小程序 3D 实时同步</small></Toolbar>
    {!edit && error && <FieldError role="alert">{error}</FieldError>}
    {items && <Table>
      <TableHeader><TableRow>
        <TableHead>金种</TableHead><TableHead>底色</TableHead>
        {parameters.map(([key,label])=><TableHead key={key}>{label}</TableHead>)}
        <TableHead>排序</TableHead><TableHead>状态</TableHead><TableHead>操作</TableHead>
      </TableRow></TableHeader>
      <TableBody>{items.map(item=><TableRow key={item.code}>
        <TableCell><div className="foil-line"><Preview item={item}/>
          <div><strong>{item.name}</strong><small>{item.code}</small></div>
        </div></TableCell>
        <TableCell>{item.baseHex}</TableCell>
        {parameters.map(([key,label])=><TableCell key={key} data-label={label}>{item[key].toFixed(2)}</TableCell>)}
        <TableCell data-label="排序">{item.sortOrder}</TableCell>
        <TableCell><Badge variant={item.enabled ? "outline" : "secondary"}>{item.enabled ? "已启用" : "已停用"}</Badge></TableCell>
        <TableCell><div className="foil-line">
          <Action size="sm" variant="ghost" disabled={busy} onClick={()=>open(item)}><Pencil/>编辑</Action>
          <Action size="sm" variant="outline" disabled={busy} onClick={()=>save({enabled:!item.enabled}, item.code)}>
            <Power/>{item.enabled ? "停用" : "启用"}
          </Action>
        </div></TableCell>
      </TableRow>)}</TableBody>
    </Table>}
    <Dialog open={!!edit} onOpenChange={next=>{if(!next && !busy) open();}}>
      {edit && <DialogContent className="foil-dialog" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{edit==="new" ? "新增金种" : "编辑金种"}</DialogTitle>
          <DialogDescription>编码仅限小写字母、数字和下划线。材质参数范围为 0 至 1。</DialogDescription>
        </DialogHeader>
        <FoilForm item={edit==="new" ? undefined : edit} busy={busy} error={error}
          save={body=>save(body,edit==="new" ? undefined : edit.code)} close={()=>open()}/>
      </DialogContent>}
    </Dialog>
  </section>;
}
