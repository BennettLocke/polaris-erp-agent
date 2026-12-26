export type RGB = [number, number, number];
export type Candidate = { main: string; light: string; dark: string; midLight?:string; uncertain: boolean };
const clamp = (x: number) => Math.max(0, Math.min(255, Math.round(x)));
export const hex = (rgb: RGB) => "#" + rgb.map(v => clamp(v).toString(16).padStart(2, "0")).join("").toUpperCase();
export const rgb = (s: string): RGB => [1,3,5].map(i => parseInt(s.slice(i,i+2),16)) as RGB;
const luma = ([r,g,b]: RGB) => .299*r + .587*g + .114*b;
const distance = (a: RGB, b: RGB) => Math.hypot(...a.map((v,i) => v-b[i]));
const hueGap = (a: number, b: number) => Math.abs((a-b+540)%360-180);
function hue([r,g,b]: RGB) {
  const top = Math.max(r,g,b), d = top - Math.min(r,g,b);
  return d === 0 ? 0 : ((top === r ? (g-b)/d : top === g ? (b-r)/d+2 : (r-g)/d+4)*60+360)%360;
}
function average(pixels: RGB[]): RGB {
  if (!pixels.length) throw Error("没有可用色样");
  return [0,1,2].map(c => pixels.reduce((sum,p) => sum+p[c],0)/pixels.length) as RGB;
}

export function samplePoint({data,width,height}: ImageData, x: number, y: number) {
  const values: RGB[] = [];
  for (let j=Math.max(0,y-3); j<=Math.min(height-1,y+3); j++) {
    for (let i=Math.max(0,x-3); i<=Math.min(width-1,x+3); i++) {
      const k = (j*width+i)*4;
      if (data[k+3] >= 200) values.push([data[k],data[k+1],data[k+2]]);
    }
  }
  return hex(average(values));
}

const hints: [RegExp, number][] = [[/咖|棕|褐/,26],[/橙|桔|橘/,25],[/黄|金/,45],[/粉/,340],
  [/红|朱/,355],[/青|孔雀|湖蓝/,180],[/蓝|靛/,211],[/绿/,130],[/紫/,280]];
export function plausibleTone(value: string, name: string) {
  const pixel = rgb(value);
  const max = Math.max(...pixel), spread = max - Math.min(...pixel);
  const hint = hints.find(([re]) => re.test(name))?.[1];
  if (hint == null) return !/黑|白|灰|银/.test(name) ||
    (spread < 48 && (!/黑/.test(name) || max < 115) && (!/白/.test(name) || max > 165));
  return spread >= 12 && max >= 25 && hueGap(hue(pixel), hint) <= (/咖|棕|褐/.test(name) ? 23 : 45)
    && (!/咖|棕|褐/.test(name) || max <= 180);
}

// Name only ranks actual photo pixels; it never supplies a replacement color.
export function extract({data,width,height}: ImageData, name: string): Candidate {
  const hint = hints.find(([re]) => re.test(name))?.[1];
  const neutral = /黑|白|灰|银/.test(name) && hint === undefined;
  const brown = /咖|棕|褐/.test(name);
  const stride = Math.max(1,Math.floor(Math.sqrt(width*height/36000)));
  const samples: {p: RGB; edge: boolean; center: number; texture:number}[] = [];
  const border = new Map<number,number>();
  const sides = new Map<number,Set<number>>();
  const key = ([r,g,b]: RGB) => (r>>5)*64+(g>>5)*8+(b>>5);
  let edges = 0;
  for (let y=0; y<height; y+=stride) for (let x=0; x<width; x+=stride) {
    const i = (y*width+x)*4;
    if (data[i+3]<210) continue;
    const p: RGB = [data[i],data[i+1],data[i+2]];
    const center = Math.min(x/width,1-x/width,y/height,1-y/height);
    const edge = center < .065;
    if (edge) { border.set(key(p),(border.get(key(p))||0)+1); edges++; }
    // A second box can touch a corner. Only repeated edge colors indicate a backdrop.
    if (edge) {
      const seen = sides.get(key(p)) ?? new Set<number>();
      if (x/width<.065) seen.add(0);
      if (x/width>.935) seen.add(1);
      if (y/height<.065) seen.add(2);
      if (y/height>.935) seen.add(3);
      sides.set(key(p),seen);
    }
    const texture = edge ? 0 : Math.abs(data[i+1]-data[i+5]) + Math.abs(data[i+1]-data[i+width*4+1]);
    samples.push({p,edge,center,texture});
  }
  const groups = new Map<number,{score:number; pixels:RGB[]}>();
  for (const {p,edge,center,texture} of samples) {
    if (edge) continue;
    const top = Math.max(...p), spread = top-Math.min(...p);
    const saturation = spread/Math.max(1,top), h = hue(p);
    if (neutral) {
      if (spread>48 || (/黑/.test(name) && top>106) || (/白/.test(name) && top<165)) continue;
    } else if (top < 25 || spread<12 || saturation<.12 || (brown && top>171)) continue;
    const gap = hint == null ? 0 : hueGap(h,hint);
    if (gap > (brown ? 18 : 54)) continue;
    const k = key(p), group = groups.get(k) ?? {score:0,pixels:[]};
    const bg = (sides.get(k)?.size ?? 0) >= 3 ? (border.get(k)||0)/Math.max(edges,1) : 0;
    const weight = Math.min(1,center*5)*(1+Math.min(18,texture)/8)/(1+75*bg);
    if (bg>.05) continue;
    group.score += weight * (neutral ? 1 : (.2+saturation)**2) * Math.exp(-((gap/32)**2));
    group.pixels.push(p);
    groups.set(k,group);
  }
  const ranked = [...groups.values()].sort((a,b) => b.score-a.score);
  if (!ranked.length) throw Error("未识别到盒面颜色");
  const base = average(ranked[0].pixels);
  const cluster = ranked.flatMap(g => g.pixels.filter(p => distance(p,base)<(brown?48:80) && (neutral || hueGap(hue(p),hue(base))<14)));
  cluster.sort((a,b) => luma(a)-luma(b));
  const quantile = (q:number) => hex(average(cluster.slice(Math.floor(cluster.length*(q-.06)),Math.ceil(cluster.length*(q+.06)))));
  const uncertain = cluster.length < samples.length*.045 || ranked[0].score < samples.length*.007 ||
    (hint != null && hueGap(hue(base),hint)>35) || (!neutral && hint == null && (ranked[1]?.score||0)>ranked[0].score*.8);
  return { main:quantile(.56), midLight:quantile(.72), light:quantile(.9), dark:quantile(.12), uncertain };
}

// Measure only pixels affected by the configured materials, skipping AA edges and deep shadows.
export function calibrationMask(black: Uint8Array, white: Uint8Array) {
  const indices: number[] = [];
  const gain = (i:number) => white[i]+white[i+1]+white[i+2]-black[i]-black[i+1]-black[i+2];
  for(let i=0;i<black.length;i+=4) if(gain(i)>120) indices.push(i);
  if (indices.length<48) throw Error("请让换色材质朝向镜头");
  indices.sort((a,b)=>gain(a)-gain(b));
  return indices.slice(Math.floor(indices.length*.48),Math.ceil(indices.length*.88));
}

export function matchRender(target: string, mask: number[], render: (value:string)=>Uint8Array) {
  const goal = rgb(target);
  let trial = goal, best = target, error = Infinity;
  for(let step=0;step<5;step++) {
    const value = hex(trial);
    const frame = render(value);
    const measured = average(mask.map(i => [frame[i],frame[i+1],frame[i+2]]));
    const delta = distance(goal,measured);
    if (delta<error) { best=value; error=delta; }
    if (delta<3) break;
    const next = trial.map((v,i)=>clamp(v+(goal[i]-measured[i])*(step<2 ? .92 : .55))) as RGB;
    if (hex(next)===value) break;
    trial=next;
  }
  return { value:best, error };
}

// A saturated tone may be outside the current lighting gamut. Only try nearby photo tones.
export function matchPhoto(shades: Candidate, match: (target:string)=>{value:string; error:number}) {
  let best = { ...match(shades.main), target:shades.main };
  if (best.error <= 32) return best;
  for (const target of new Set([shades.midLight,shades.light,shades.dark])) {
    if (!target || target===shades.main || distance(rgb(target),rgb(shades.main))>32) continue;
    const trial = match(target);
    if (trial.error < best.error) best = {...trial,target};
    if (best.error<=32) break;
  }
  return best;
}

export function previewInk(color:string) {
  const [r,g,b] = rgb(color).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  return .2126*r+.7152*g+.0722*b > .179 ? "#000000" : "#FFFFFF";
}
