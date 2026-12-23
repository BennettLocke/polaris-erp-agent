import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Playwright WebGL2 smoke test of the compiled engine, not a WeChat device.
export async function checkWxEngine(page, proof, snapshot = null) {
  const bundle = await readFile(resolve(process.env.UNI_OUTPUT_DIR || 'dist/build/mp-weixin', 'package-model/wxcomponents/three-scene/engine.cjs.js'), 'utf8');
  await page.addScriptTag({content: 'window.module={exports:{}};\n' + bundle});
  return page.evaluate(async ({proof, snapshot}) => {
    const canvas = document.createElement('canvas');
    const files = new Map(), temp = new Map();
    const read = async path => {
      const result = await fetch(path);
      if (!result.ok) throw Error(path);
      return result.arrayBuffer();
    };
    const fs = {
      mkdirSync() {},
      readFile({filePath,success,fail}) {
        let path = filePath.endsWith('.bin') ? '/environment' : '/' + filePath;
        if (snapshot?.localFiles) {
          path = filePath;
        } else if (snapshot) {
          if (filePath.endsWith('.bin')) path = snapshot.environment;
          else if (filePath.startsWith('proof-plates/')) path = snapshot.prefix + filePath.slice('proof-plates/'.length);
          else if (filePath !== proof.model.url) return fail();
          else path = proof.model.url;
        }
        files.set(path,true);
        read(path).then(data=>success({data})).catch(fail);
      },
      writeFileSync(path,bytes) { temp.set(path, URL.createObjectURL(new Blob([bytes], {type:path.endsWith('.png')?'image/png':'image/jpeg'}))); },
      unlinkSync(path) { URL.revokeObjectURL(temp.get(path)); temp.delete(path); },
    };
    const api = { env: { USER_DATA_PATH: 'local' }, getFileSystemManager:()=>fs,
      createOffscreenCanvas:()=>document.createElement('canvas') };
    canvas.requestAnimationFrame = window.requestAnimationFrame.bind(window);
    canvas.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
    canvas.createImage = () => {
      const img = new Image();
      const src=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'src');
      Object.defineProperty(img,'src',{ get:()=>src.get.call(img),set:path=>src.set.call(img,temp.get(path)) });
      return img;
    };
    let ready = false, error;
    const renderProfile = snapshot?.profile ? await (await fetch(snapshot.profile)).json() : undefined;
    const [width,height] = snapshot?.size || [640,900];
    const begin = performance.now();
    const controller = window.module.exports.createScene({
      api, canvas, width, height, displayWidth:width/2,displayHeight:height/2, config: proof.model.config,
      skuKey:proof.skuKey, renderProfile, src:snapshot ? proof.model.url : 'models/16', openness:0, active:true,
      onReady(detail){ready=detail;},onLoadError(detail){ error=detail; }
    });
    let state, glError, back, readyMs;
    const frames = {};
    try {
      await controller.ready;
      if (error) throw Error(JSON.stringify(error));
      readyMs = Math.round(performance.now() - begin);
      if (snapshot?.capture) {
        if (controller.state.openness !== 0) throw Error('Expected closed lid');
        await new Promise(done => requestAnimationFrame(done));
        frames.initial = canvas.toDataURL();
      }
      const finger = (identifier,x,y)=>({identifier,x,y});
      const touch = (type,change,touches=change)=>controller.touch({type,changedTouches:change,touches});
      const a=finger(1,95,200),b=finger(2,215,200);
      touch('touchstart',[a]);touch('touchstart',[b],[a,b]);
      const c=finger(1,70,245), d=finger(2,250,245);
      touch('touchmove',[c,d]);touch('touchend',[c,d],[]);
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      state = controller.state;
      async function selectView(value, openness, pitch) {
        controller.command({type:'proof-view',value});
        const start = performance.now();
        while (performance.now()-start < 60000) {
          await new Promise(done=>requestAnimationFrame(done));
          const current = controller.state;
          if (current.preset === value && current.openness === openness &&
            Math.abs(current.pitch * 180 / Math.PI - pitch) < .01 &&
            Math.hypot(...(current.pan ?? [])) < 1e-7) return;
        }
        throw Error(value + ' failed: ' + JSON.stringify(controller.state));
      }
      if (snapshot?.capture) {
        await selectView('front',0,62);
        frames.front = canvas.toDataURL();
        if (!snapshot.compare) {
          await selectView('left',0,37);
          frames.left = canvas.toDataURL();
        }
      }
      if (!snapshot?.compare) {
        await selectView('inside',1,57);
        if (snapshot?.capture) frames.inside = canvas.toDataURL();
      }
      await selectView('back',0,snapshot ? 70 : -70);
      glError = canvas.getContext('webgl2').getError();
      back = snapshot ? canvas.toDataURL() : null;
    } finally { controller.dispose(); }
    const plates = [...files.keys()].filter(p=>p.includes('static/proof') || p.endsWith('.rgba') || p.endsWith('.png')).length;
    return { ready, readyMs, state, plates, remaining:temp.size, glError, back, frames };
  }, { proof, snapshot });
}
