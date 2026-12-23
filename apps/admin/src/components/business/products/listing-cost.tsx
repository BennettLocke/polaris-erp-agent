export type Cost = number | string | null;
export type Supplier = {id: number; name: string};

export function validCost(value?: Cost) {
  return value == null || value === "" || (/^[0-9]{1,8}(?:\.[0-9]{1,2})?$/.test(String(value)) && Number(value) > 0);
}

export function CostField({value, set, unit, disabled, placeholder="选填"}: {
  value?: Cost; set: (value: string) => void; unit: string; disabled?: boolean; placeholder?: string;
}) {
  const valid = validCost(value);
  return <label>进货价（元 / {unit}）
    <input inputMode="decimal" placeholder={placeholder} value={value ?? ""} disabled={disabled}
      aria-invalid={!valid} onChange={e=>set(e.target.value)}/>
    {!valid && <span role="alert">请输入正数，整数最多 8 位，小数最多 2 位</span>}
  </label>;
}

export function SupplierField({items, value, set, fixed, disabled, empty="未指定"}: {
  items: Supplier[]; value: number; set: (value: number) => void; fixed?: number; disabled?: boolean; empty?: string;
}) {
  const chosen = fixed ?? value;
  const missing = !!chosen && !items.some(s=>s.id === chosen);
  return <label>供货商
    <select value={chosen} disabled={disabled || fixed != null} onChange={e=>set(Number(e.target.value))}>
      <option value={0}>{fixed === 0 ? "系列供货商冲突" : empty}</option>
      {missing && <option value={chosen}>供货商不可用</option>}
      {items.map(s=><option key={s.id} value={s.id}>{s.name}{fixed === s.id ? "（系列固定）" : ""}</option>)}
    </select>
    {fixed === 0 && <span role="alert">请先在供货商页面统一系列绑定</span>}
  </label>;
}
