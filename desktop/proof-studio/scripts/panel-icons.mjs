import { writeFile,copyFile } from 'node:fs/promises';
import { Plug, FolderOpen, Save, Plus, PanelsTopLeft, Eraser, Waves, Layers, RefreshCw, ExternalLink, Scan } from 'lucide';

const icons={plug:Plug,scan:Scan,'folder-open':FolderOpen,save:Save,plus:Plus,'panels-top-left':PanelsTopLeft,eraser:Eraser,waves:Waves,layers:Layers,'refresh-cw':RefreshCw,'external-link':ExternalLink};
function generate(icons) {
  const ns='http://www.w3.org/2000/svg';
  for(const el of document.querySelectorAll('[data-icon]')) {
    const svg=document.createElementNS(ns,'svg');
    svg.setAttribute('viewBox','0 0 24 24');
    for(const [name,attributes] of icons[el.dataset.icon]){
      const shape=document.createElementNS(ns,name);
      for(const [key,value] of Object.entries(attributes)) shape.setAttribute(key,value);
      svg.appendChild(shape);
    }
    el.replaceWith(svg);
  }
}
await writeFile('illustrator/icons.js','// Lucide icons, see LICENSE.lucide\n('+generate.toString()+')('+JSON.stringify(icons)+');\n');
await copyFile('node_modules/lucide/LICENSE','illustrator/LICENSE.lucide');
