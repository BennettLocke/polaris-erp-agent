(function () {
  'use strict';
  window.SJUpscale = function ({$,host,node,client,task,status,login,open,close}) {
    const fs=node.require('fs'), Buffer=node.require('buffer').Buffer;
    const before=$('hdBefore'), after=$('hdAfter'), view=$('hdView'), picture=$('hdPicture');
    const notice='仅确认后上传预览中的图片至火山引擎 MediaKit，按实际用量计费。';
    let source=null, result=null, multiple=2, zoom=1;
    const size=(w,h)=>w+' × '+h;
    function choice(n) {
      if (!source) return '';
      const {w,h}=source, long=Math.max(w,h), short=Math.min(w,h);
      if (w*h*n*n>24000000) return '';
      if (short>=256 && long<=2048) return '专业版 · 保真优先';
      if (short>=16 && short<=1440 && long<=2160 && long*n<=6144) return '标准版';
      return '';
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
      $('hdTool').textContent=choice(multiple);
      for (const b of $('hdScale').children) {
        const n=Number(b.dataset.factor);
        b.setAttribute('aria-pressed',String(n===multiple));
        b.disabled=busy || !ready || !choice(n) || (!!result && n===multiple);
        b.querySelector('span').textContent=ready?(choice(n)?size(n*source.w,n*source.h)+' px':'尺寸超限'):'';
      }
      $('hdNotice').textContent=result?'请核对文字、边缘和颜色。结果以 RGB 位图嵌入，不改动链接源文件。':notice;
      $('hdKeep').disabled=busy;
      $('hdRun').disabled=busy || !ready || !choice(multiple);
      $('hdApply').disabled=busy || !result;
    }
    function drop(img) {
      if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
      img.removeAttribute('src');
    }
    function clear() {
      source=result=null;
      drop(before);drop(after);
      zoom=1;multiple=2;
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
    function setFactor(n) {
      if (result) {drop(after);result=null;split(50);}
      multiple=n;
      render(true,false);
      status('预计输出 '+size(source.w*n,source.h*n)+' px，尚未上传');
    }
    for (const b of $('hdScale').children) b.onclick=()=>{
      const n=Number(b.dataset.factor);
      if (!source) return;
      if (!result) return setFactor(n);
      open('更改放大倍率？','更改倍率','当前高清结果将被清除。重新生成将另行计费。',()=>{close();setFactor(n);});
    };

    async function decode(img,data) {
      drop(img);
      img.src=URL.createObjectURL(new Blob([new Uint8Array(data)]));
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
        source={id,w,h,path:decodeURIComponent(out),linked:kind==='linked'};
        if (!choice(2)) throw Error('当前图片尺寸不支持放大，请选用长边不超过 2048 px 的图片');
        if (!choice(multiple)) multiple=2;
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
      if (!source || result) return;
      if (!client.active()) return login();
      task(async()=>{
        await host('verify',source.id);
        status('正在放大图片，请稍候…');
        try {
          const data=await client.enlarge(source.png,multiple);
          await decode(after,data);
          if(after.naturalWidth!==source.w*multiple || after.naturalHeight!==source.h*multiple)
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
