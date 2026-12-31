// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MakingTabs } from "../src/components/business/products/pouch-pricing";
import { FoilForm } from "../src/components/business/products/foil-swatches";

let root, host;
beforeEach(()=>{
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(()=>{
  act(()=>root.unmount());
  host.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});
test("色卡是独立的设置页签，开单时不显示", ()=>{
  const open = vi.fn();
  const render = foil => act(()=>root.render(<MakingTabs projects={[]} foil={foil}/>));
  render();
  expect(host.textContent).not.toContain("烫金箔色卡");
  render({active:false,open});
  const tab = host.querySelector(".pp-categories button:last-child");
  expect(tab.textContent).toBe("烫金箔色卡");
  act(()=>tab.click());
  expect(open).toHaveBeenCalledOnce();
  render({active:true,open});
  expect(tab.getAttribute("aria-pressed")).toBe("true");
  expect(host.querySelector(".pp-crafts")).toBeNull();
});

test("实时预览与数值校验，编辑不能改变编码", ()=>{
  const save = vi.fn();
  const show = item => act(()=>root.render(<FoilForm key={item?.code} item={item} save={save}/>));
  const find = selector=>host.querySelector(selector);
  const input = (selector,value)=>act(()=>{
    const el = find(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,value);
    el.dispatchEvent(new Event("input",{bubbles:true}));
  });
  show();
  const submit = find('[type="submit"]');
  input("#foil-name","试色");
  input("#foil-code","foil_1");
  input("#foil-hex","#aabbcc");
  expect(find('[type="color"]').value).toBe("#aabbcc");
  input("#holoIntensity","1.1");
  expect(submit.disabled).toBe(true);
  input("#holoIntensity","0.7");
  expect(find(".foil-preview span").style.opacity).toBe("0.7");
  act(()=>submit.click());
  expect(save).toHaveBeenCalledWith(expect.objectContaining({baseHex:"#AABBCC",code:"foil_1",holoIntensity:.7}));
  show(save.mock.calls[0][0]);
  expect(find("#foil-code").disabled).toBe(true);
});
