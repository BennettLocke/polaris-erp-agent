import {regionPath} from '../src/proof-material.js';

// Deliberately synthetic separation input, never the user's Illustrator cache.
export function halfProofArt(region,second=false){
  const front=region.key==='front';
  const w=2048,h=Math.round(w*223/350);
  const sheet=()=>{
    const canvas=document.createElement('canvas');
    canvas.width=w;canvas.height=h;
    const c=canvas.getContext('2d');
    c.scale(w/350,h/223);
    return c;
  };
  const gold='#ffe0a0',ivory='#fff1cd',dark='#570d18',accent='#eea954';
  const art=sheet(),grain=sheet(),auto=sheet(),uv=sheet();
  const text=(c,str,x,y,size,color=gold,font='Noto Serif SC, SimSun',weight=600,align='center')=>{
    c.fillStyle=color;c.textAlign=align;c.font=weight+' '+size+'px '+font;c.fillText(str,x,y);
  };
  const small=(c,s,x,y,size=3.5,color=gold,align='center')=>text(c,s,x,y,size,color,'Arial, Microsoft YaHei',600,align);
  const stroke=(c,pts,color=gold,width=.42)=>{
    c.strokeStyle=color;c.lineWidth=width;c.beginPath();
    for(const p of pts)c.lineTo(...p);
    c.stroke();
  };
  const disk=(c,x,y,r,color)=>{c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();};
  const wave=(c,base,i,side)=>{
    const p=[];
    for(let x=0;x<=350;x+=.8){
      const z=side?350-x:x;
      const bend=19*Math.exp(-(((z-70)/42)**2))+26*Math.exp(-(((z-305)/39)**2));
      p.push([x,base+i*2.6-bend+3.4*Math.sin(z*.068+i*.12)+2.5*Math.cos(z*.16+i*.077)]);
    }
    stroke(c,p,'#52242a',.62);
  };
  // Crop witness: starts in the non-printing margin, continues into both
  // horizontal sides. Cyan endpoints must never survive the front cut.
  if(front){
    for(let i=0;i<28;i++)wave(auto,157,i,false);
    for(let i=0;i<15;i++)wave(auto,29,i,true);
    for(let j=0;j<10;j++){
      const p=[];
      for(let x=0;x<=350;x+=.6){
        const y=171+j*2.45+8*Math.cos(.04*x+j*.11)+2.3*Math.sin(.13*x+j*.23);
        p.push([x,y]);
      }
      stroke(grain,p,'#000',.55);
    }
    for(const c of [art,uv]){
      stroke(c,[[0,111.5],[30,111.5]],gold,1.25);
      stroke(c,[[320,111.5],[350,111.5]],gold,1.25);
      disk(c,6,111.5,2,'#00ffff');disk(c,344,111.5,2,'#00ffff');
    }
    // Local spot UV: the name, sun and two strokes. The ordinary ink
    // under the varnish remains present in art, just like the CEP exporter.
    for(const c of [art,uv]){
      text(c,second?'山':'云',135,122,52,ivory);
      text(c,second?'岚':'岫',213,122,52,ivory);
      disk(c,175,56,5.6,gold);
    }
    for(let i=0;i<19;i++){
      const pts=[];
      for(let x=39;x<=311;x+=.6) {
        const z=(x-39)/272;
        const y=135+2.5*Math.sin(z*22+i*.09)+i*.88
          -(1-i*.041)*(20*Math.exp(-(((z-.13)/.09)**2))+16*Math.exp(-(((z-.9)/.08)**2))
          +7*Math.exp(-(((z-.45)/.09)**2))+1.45*Math.cos(x*.43+i*.19));
        pts.push([x,y]);
      }
      stroke(art,pts,i%5===0?ivory:accent,i%5===0 ? .52 : .25);
    }
    small(art,'W U Y I    /    R O C K    T E A',175,70,3.35);
    text(art,'武 夷 岩 茶',175,167,7,ivory);
    stroke(art,[[129,164.5],[148,164.5]],gold,.38);
    stroke(art,[[202,164.5],[221,164.5]],gold,.38);
    text(art,'山 中 有 岚    ·    盏 中 有 韵',175,180,4.2,gold);
  }else{
    for(let n=0;n<35;n++){
      const pts=[];
      for(let t=0;t<=360;t++){
        const a=t*Math.PI/180, r=13+n*1.37+Math.sin(a*5+n*.09)*3+Math.cos(a*3)*2;
        pts.push([238+r*Math.cos(a),110+r*Math.sin(a)]);
      }
      stroke(grain,pts,'#000',.46);
    }
    for(const c of [art,uv]){
      c.lineWidth=.8;c.strokeStyle=gold;c.strokeRect(218,90,40,40);
      text(c,'山岚',238,108,13,ivory);
      text(c,'茶礼',238,123,13,ivory);
    }
    small(art,'S E R I E S    /    0 1',55,70,3.7,gold,'left');
    text(art,second?'山岚':'云岫',54,101,25,ivory,'Noto Serif SC, SimSun',600,'left');
    stroke(art,[[55,111],[144,111]],gold,.46);
    text(art,'一 盏 见 山    一 味 入 心',55,126,5.6,ivory,'Noto Serif SC, SimSun',500,'left');
    small(art,'W U Y I    R O C K    T E A',55,139,3.35,gold,'left');
    small(art,'350 × 223 mm     /     SJ1045',55,158,3.45,gold,'left');
  }
  for(const [n,x,y,dx,dy] of [['01',20,20,1,1],['02',330,20,-1,1],['03',330,203,-1,-1],['04',20,203,1,-1]]){
    stroke(art,[[x+dx*10,y],[x,y],[x,y+dy*10]],ivory,.55);
    small(art,n,x+dx*6,y+(dy===1?7.6:-4.4),3.6,ivory);
  }
  stroke(art,[[171.8,25],[175,21.5],[178.2,25]],ivory,.7);
  stroke(art,[[175,21.5],[175,29]],ivory,.7);
  small(art,front?'正面    /    FRONT':'背面    /    BACK',175,36,4.3,ivory);
  small(art,(front?'A':'B')+'   /   SJ1045     ·     '+(second?'V2':'V1'),175,199,3.35);
  const out={};
  for(const [key,c] of Object.entries({art,grain,uv,'auto-3000':auto})){
    c.resetTransform();
    c.globalCompositeOperation='destination-in';
    c.fillStyle=dark;c.fill(regionPath(region,w,h),'evenodd');
    out[key]=c.canvas.toDataURL('image/png').split(',')[1];
  }
  return out;
}

export function genericCover(){
  const c=document.createElement('canvas');c.width=1000;c.height=800;
  const p=c.getContext('2d');
  p.fillStyle='#8a171b';p.fillRect(0,0,1000,800);
  p.strokeStyle='#e9c37e';p.lineWidth=2;p.strokeRect(58,58,884,684);
  p.fillStyle='#ffebbf';p.textAlign='center';
  p.font='600 84px Noto Serif SC, SimSun';p.fillText('礼盒设计预览',500,415);
  p.font='26px Arial';p.fillText('P A C K A G I N G     /     P R O O F',500,492);
  return c.toDataURL().split(',')[1];
}
