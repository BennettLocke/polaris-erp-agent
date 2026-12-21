(function () {
  'use strict';
  window.SJUpscale = function ({$,host,node,client,task,status,login,open,close}) {
    const fs=node.require('fs'), Buffer=node.require('buffer').Buffer;
    const before=$('hdBefore'), after=$('hdAfter'), view=$('hdView'), picture=$('hdPicture');
    const notice='仅确认后上传预览中的图片至火山引擎 MediaKit，按实际用量计费。';
    const input=$('hdFactor');
    let source=null, result=null, mode='6', zoom=1;
    const size=(w,h)=>w+' × '+h;
    function limits(w,h) {
      const long=Math.max(w,h), short=Math.min(w,h);
      const pro=short>=256 && long<=2048;
      if (!pro && (short<16 || short>1440 || long>2160))
        throw Error('当前图片尺寸不支持放大，请选用长边不超过 2048 px 的图片');
      // Match the API's worst-case rounding on both edges, in hundredths of a step.
      let low=100, high=Math.min(pro?3000:800,Math.floor((pro?10240:6144)*100/long));
      while (low<high) {
        const mid=Math.ceil((low+high)/2);
        if (Math.ceil(w*mid/100)*Math.ceil(h*mid/100)<=8192*8192) low=mid;
        else high=mid-1;
      }
      return {max:low/100,tool:pro?'专业版 · 保真优先':'标准版'};
    }
    function factor() {
      const raw=mode==='custom'?input.value:mode;
      return /^[1-9][0-9]?(?:\.[0-9]{1,2})?$/.test(raw)?Number(raw):0;
    }
    function estimate(n) {
      const k=Math.round(n*100);
      return Math.round(source.w*k/100)+'×'+Math.round(source.h*k/100);
    }
    function render(active,busy) {
      $('hd').hidden=!active;
      $('hdRun').hidden=!active || !!result;
      $('hdApply').hidden=!active || !result;
      $('hdKeepRow').hidden=!active;
      if (!active) return;
      const ready=!!source;
      $('kind').textContent=ready ? (source.linked?'链接图':'嵌入图') : '未选取';
      $('hdEmpty').hidden=ready;
      $('hdPreview').hidden=!ready;
      $('hdSize').textContent=ready?size(source.w,source.h)+' px':'';
      after.hidden=$('hdCompare').hidden=$('hdDivider').hidden=!result;
      $('hdTool').textContent=ready?source.tool:'';
      const multiple=factor(), valid=ready && multiple>1 && multiple<=source.max;
      for (const b of $('hdScale').children) {
        const key=b.dataset.factor, n=Number(key), custom=key==='custom';
        b.setAttribute('aria-pressed',String(key===mode));
        b.disabled=busy || !ready || (!custom && (n>source.max || (!!result && key===mode)));
        b.querySelector('span').textContent=!ready?'':custom?'最高 '+source.max+' 倍':
          n<=source.max?estimate(n):'尺寸超限';
      }
      $('hdCustom').hidden=!ready || mode!=='custom';
      input.disabled=busy || !!result;
      input.setAttribute('aria-invalid',String(!valid));
      $('hdEstimate').textContent=!ready?'':valid?'预计 '+estimate(multiple)+' px':
        multiple>source.max?'最高 '+source.max+' 倍':'大于 1，最多两位小数';
      $('hdNotice').textContent=result?'请核对文字、边缘和颜色。结果以 RGB 位图嵌入，不改动链接源文件。':notice;
      $('hdKeep').disabled=busy;
      $('hdRun').disabled=busy || !valid || !!result;
      $('hdApply').disabled=busy || !result;
    }
    function drop(img) {
      if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
      img.removeAttribute('src');
    }
    function clear() {
      source=result=null;
      drop(before);drop(after);
      zoom=1;mode='6';input.value='2';
      $('hdKeep').checked=true;
      $('hdSplit').value=50;
      picture.style.setProperty('--split','50%');
    }
    function resize(n) {
      if (!source || !view.clientWidth) return;
      const {w,h}=source,scale=Math.min((view.clientWidth-1)/w,(view.clientHeight-1)/h);
      const x=(view.scrollLeft+view.clientWidth/2)/view.scrollWidth;
      const y=(view.scrollTop+view.clientHeight/2)/view.scrollHeight;
      zoom=Math.min(16,Math.max(1,n));
      picture.style.width=Math.max(1,scale*w*zoom)+'px';
      picture.style.height=Math.max(1,scale*h*zoom)+'px';
      view.scrollLeft=x*view.scrollWidth-view.clientWidth/2;
      view.scrollTop=y*view.scrollHeight-view.clientHeight/2;
      $('hdZoom').textContent=Math.round(zoom*100)+'%';
      $('hd-minus').disabled=zoom<=1;
      $('hd-plus').disabled=zoom>=16;
    }
    $('hd-minus').onclick=()=>resize(zoom/2);
    $('hd-plus').onclick=()=>resize(zoom*2);
    $('hd-fit').onclick=()=>resize(1);
    new ResizeObserver(()=>resize(zoom)).observe(view);
    const split=percent=>{
      const value=Math.round(Math.max(0,Math.min(100,percent)));
      picture.style.setProperty('--split',value+'%');
      $('hdSplit').value=value;
    };
    $('hdSplit').oninput=e=>split(e.target.valueAsNumber);
    function drag(e) {
      if (!result) return;
      const r=picture.getBoundingClientRect();
      split(100*(e.clientX-r.left)/r.width);
    }
    picture.onpointerdown=e=>{if(result){picture.setPointerCapture(e.pointerId);drag(e);}};
    picture.onpointermove=e=>{if (picture.hasPointerCapture(e.pointerId)) drag(e);};
    function setFactor(key) {
      if (result) {drop(after);result=null;split(50);}
      mode=key;
      render(true,false);
      if (mode==='custom') {input.focus();input.select();}
      status('本地预览，尚未上传');
    }
    input.oninput=()=>{
      if (input.disabled || mode!=='custom') return;
      render(true,false);
      status('本地预览，尚未上传');
    };
    for (const b of $('hdScale').children) b.onclick=()=>{
      const n=b.dataset.factor;
      if (!source) return;
      if (!result) return setFactor(n);
      open('更改放大倍率？','更改倍率','当前高清结果将被清除。重新生成将另行计费。',()=>{close();setFactor(n);});
    };

    async function decode(img,data) {
      drop(img);
      img.src=URL.createObjectURL(new Blob([new Uint8Array(data.buffer,data.byteOffset,data.byteLength)]));
      try { await img.decode(); }
      catch (_) { drop(img); throw Error('无法解码图片，请检查文件或更换图片'); }
    }
    async function encode(canvas) {
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if (!blob) throw Error('图片编码失败，未修改原图');
      return Buffer.from(await blob.arrayBuffer());
    }
    function canvasFor(img) {
      const c=document.createElement('canvas');
      c.width=img.naturalWidth;c.height=img.naturalHeight;
      c.getContext('2d').drawImage(img,0,0);
      return c;
    }
    async function capture() {
      const [,id,file,out,kind]=await host('upscale');
      try {
        let data;
        try {
          const path=decodeURIComponent(file);
          if (fs.statSync(path).size>32*1024*1024) throw Error('源文件超过 32 MB，请先另存为较小的图片');
          data=fs.readFileSync(path);
        } finally { await host('release',id); }
        await decode(before,data);
        const w=before.naturalWidth,h=before.naturalHeight;
        if (Math.min(w,h)<16 || Math.max(w,h)>2160) throw Error('图片短边至少 16 px，长边最多 2160 px');
        source={id,w,h,path:decodeURIComponent(out),linked:kind==='linked',...limits(w,h)};
        input.max=String(source.max);
        if (source.max<6) {
          mode='custom';
          input.value=source.max>=4?'4':'2';
        }
        const canvas=canvasFor(before), ctx=canvas.getContext('2d');
        const pixels=ctx.getImageData(0,0,w,h).data;
        source.alpha=false;
        for(let i=3;i<pixels.length;i+=4) if(pixels[i]!==255) {source.alpha=true;break;}
        // Only rendered pixels leave the panel. Keep the original alpha mask locally.
        if (source.alpha) {
          ctx.globalCompositeOperation='destination-over';
          ctx.fillStyle='#ffffff';ctx.fillRect(0,0,w,h);
        }
        source.png=await encode(canvas);
        if (source.png.length>10*1024*1024) throw Error('转换后 PNG 超过 10 MB，请缩小图片');
        render(true,true);
        resize(1);
        status('本地预览，尚未上传');
      } catch(e) {clear();throw e;}
    }
    $('hdRun').onclick=()=>{
      const multiple=factor();
      if (!source || result || multiple<=1 || multiple>source.max) return;
      if (!client.active()) return login();
      task(async()=>{
        await host('verify',source.id);
        status('正在放大图片，请稍候…');
        try {
          const data=await client.enlarge(source.png,multiple);
          await decode(after,data);
          const k=Math.round(multiple*100);
          if(Math.abs(after.naturalWidth*100-source.w*k)>=100 || Math.abs(after.naturalHeight*100-source.h*k)>=100)
            throw Error('返回的图片尺寸不符，未替换原图');
          if (source.alpha) {
            const c=canvasFor(after),ctx=c.getContext('2d');
            ctx.globalCompositeOperation='destination-in';
            ctx.drawImage(before,0,0,c.width,c.height);
            const masked=await encode(c);
            await decode(after,masked);
            result=masked;
          } else result=data;
          split(50);
          status('放大完成 · '+size(after.naturalWidth,after.naturalHeight)+' px，待确认','done');
        } catch(e) {drop(after);throw e;}
      });
    };
    function replace() {
      task(async()=>{
        if (!source || !result) return;
        const {id,path}=source, keep=$('hdKeep').checked;
        await host('verify',id);
        let written=false, cleaned=true;
        try {
          const fd=fs.openSync(path,'wx');
          written=true;
          try {fs.writeFileSync(fd,result);} finally {fs.closeSync(fd);}
          await host('replaceImage',id,keep?'keep':'replace');
        } finally {
          if (written) try {fs.unlinkSync(path);} catch (_) {cleaned=false;}
        }
        clear();
        status(cleaned?(keep?'已原位替换，原图已隐藏':'已原位替换，未保留原对象'):'已替换，临时高清图未能清理',cleaned?'done':'warn');
      });
    }
    $('hdApply').onclick=()=>{
      if (!result) return;
      if ($('hdKeep').checked) return replace();
      open('不保留原图？','确认替换','将移除文档内的原对象。磁盘上的源文件不变。',()=>{close();replace();});
    };
    return {render,capture,clear,hasResult:()=>!!result};
  };
})(window);
