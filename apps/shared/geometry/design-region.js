export function createRegionTools({ Matrix4, Vector3 }) {
  const REGION_NAMES={front:'正面设计区域',back:'背面设计区域'};
  const MAX_INNERS=12;
  function regionName(key) {
    return REGION_NAMES[key]??'小盒子设计区域'+Number(key.slice(5));
  }

  function guideKey(name){
    const inner=/^小盒子设计区域([1-9]\d*)?$/.exec(name);
    return inner?'inner'+(inner[1]||1):Object.keys(REGION_NAMES).find(k=>REGION_NAMES[k]===name);
  }

  function namedRegions(root,strict=false,issues) {
    const regions={};
    const invalid=new Set();
    root.traverse(node=>{
      const name=node.userData?.name??node.name;
      const key=guideKey(name);
      if(!key){
        if(strict && /设计区域/.test(name)){
          const message='区域命名不规范：'+name+'，请使用正面设计区域、背面设计区域或小盒子设计区域1 等连续编号';
          if(!issues)throw Error(message);
          node.visible=false;
          issues.push(message);
        }
        return;
      }
      node.visible=false;
      if(invalid.has(key))return;
      if(regions[key] || !node.isMesh || node.isSkinnedMesh){
        const message=name+'必须是唯一的平面网格';
        if(!issues)throw Error(message);
        issues.push(message);
        invalid.add(key);
        delete regions[key];
        return;
      }
      if(key.startsWith('inner') && Number(key.slice(5))>MAX_INNERS) throw Error('目前最多支持 '+MAX_INNERS+' 个小盒');
      regions[key]=node;
    });
    return regions;
  }

  // Resolve surfaces at the closed pose. A guide only supplies a clipping
  // polygon; printing and animation always belong to the actual box mesh.
  function boxPanels(root,helpers) {
    const parts={};
    root.updateWorldMatrix(true,true);
    root.traverse(node=>{
      const name=node.userData?.name??node.name;
      const inner=/^小盒子([1-9]\d*)?$/.exec(name);
      const key=inner?'inner'+(inner[1]||1):name==='顶盖'?'front':name==='底盖'?'back':null;
      if(!key){
        if(/^小盒子[.\d]/.test(name) || /^(顶盖|底盖)\.\d+$/.test(name))
          throw Error('盒体名称不明确：'+name+'，请使用顶盖、底盖或小盒子1 等连续编号');
        return;
      }
      if(inner && Number(inner[1])>MAX_INNERS) throw Error('目前最多支持 '+MAX_INNERS+' 个小盒');
      if(parts[key]) throw Error('盒体名称重复：'+name);
      parts[key]=node;
    });
    // Existing templates may use a nonstandard mesh name and a child guide.
    for(const [key,helper] of Object.entries(helpers)){
      if(parts[key]) continue;
      if(!helper.parent?.isMesh || Object.values(parts).includes(helper.parent))
        throw Error(regionName(key)+'没有对应盒体，请核对顶盖、底盖和小盒子编号');
      parts[key]=helper.parent;
    }
    if(!parts.front || !parts.back) throw Error('未找到'+(!parts.front?'顶盖':'底盖')+'，请核对网格对象名称');
    const ordered={front:parts.front,back:parts.back};
    const count=Object.keys(parts).length-2;
    for(let i=1;i<=count;i++){
      const key='inner'+i;
      if(!parts[key]) throw Error('缺少小盒子'+i+'，盒体编号须从 1 连续排列');
      ordered[key]=parts[key];
    }
    return ordered;
  }

  function traceBorder(component,points) {
    const edges=new Map();
    for(const {ids} of component) for(let i=0;i<3;i++){
      const a=ids[i],b=ids[(i+1)%3];
      if(!edges.delete(b+':'+a)) {
        if(edges.has(a+':'+b)) throw Error('设计区域有重叠三角面');
        edges.set(a+':'+b,[a,b]);
      }
    }
    const next=new Map(edges.values());
    if(next.size!==edges.size || next.size<3) throw Error('设计区域边界未闭合');
    const first=next.keys().next().value, loop=[];
    let curr=first;
    do {
      if(!next.has(curr)) throw Error('设计区域存在断边');
      loop.push(points[curr]);
      const prev=curr;
      curr=next.get(prev);
      next.delete(prev);
    } while(curr!==first);
    if(next.size) throw Error('设计区域须为无孔的单一闭合轮廓');
    return loop;
  }

  // Weld in millimetres rather than by vertex ID: GLB seams duplicate vertices
  // wherever UV islands or surface normals change.
  function designRegion(face,helper,hit) {
    const {part,center,x,y,z,width,height}=face;
    let transform;
    if(helper){
      part.updateWorldMatrix(true,false);
      helper.updateWorldMatrix(true,false);
      transform=new Matrix4().copy(part.matrixWorld).invert().multiply(helper.matrixWorld);
    }
    const {index,attributes:{position,normal}}=(helper??part).geometry;
    const ids=[], points=[], weld=new Map(), p=new Vector3();
    const round=n=>Math.round(n*1000)/1000;
    const custom=hit!==undefined;
    const w=custom?0:round(width*1000), h=custom?0:round(height*1000);
    for(let i=0;i<position.count;i++){
      p.fromBufferAttribute(position,i);
      if(transform) p.applyMatrix4(transform);
      p.sub(center);
      if(Math.abs(p.dot(z))>(helper ? .001 : .000001)){
        if(helper) throw Error('辅助面不在对应盒面上，请核对闭盒时的位置和编号');
        ids.push(-1);
        continue;
      }
      const u=round(w/2+p.dot(x)*1000), v=round(h/2-p.dot(y)*1000);
      if(!helper && normal && p.fromBufferAttribute(normal,i).dot(z)<.99999){
        ids.push(-1);
        continue;
      }
      if(!custom && (u<-.001 || u>w+.001 || v<-.001 || v>h+.001)) throw Error('辅助面超出画板');
      const key=u+':'+v;
      if(!weld.has(key)){
        weld.set(key,points.length);
        points.push(custom?[u,v]:[Math.max(0,Math.min(w,u)),Math.max(0,Math.min(h,v))]);
      }
      ids.push(weld.get(key));
    }
    const triangles=[], owners=new Map();
    for(let i=0;i<(index?.count??position.count);i+=3) {
      const t=[0,1,2].map(k=>ids[index?index.getX(i+k):i+k]);
      if(t.includes(-1)) continue;
      const [a,b,c]=t.map(id=>points[id]);
      const det=(b[0]-a[0])*(c[1]-a[1])-(c[0]-a[0])*(b[1]-a[1]);
      if(!det || (!helper && det>0)) continue;
      if(det>0) t.reverse();
      const tri={ids:t,area:Math.abs(det)/2,start:i,neighbors:[]};
      triangles.push(tri);
      for(let j=0;j<3;j++){
        const a=t[j],b=t[(j+1)%3],key=Math.min(a,b)+':'+Math.max(a,b);
        const other=owners.get(key);
        if(other) {other.neighbors.push(tri);tri.neighbors.push(other);}
        else owners.set(key,tri);
      }
    }
    const groups=[];
    for(const tri of triangles){
      if(tri.used) continue;
      const list=[tri];
      tri.used=true;
      let area=0;
      for(const t of list) {
        area+=t.area;
        for(const n of t.neighbors) if(!n.used) {n.used=true;list.push(n);}
      }
      groups.push({list,area});
    }
    groups.sort((a,b)=>b.area-a.area);
    const main=custom?groups.find(g=>g.list.some(t=>t.start===hit)):groups[0];
    if(!main || (helper && groups.length!==1) || (!helper && main.area<w*h*.45))
      throw Error('没有识别到可靠的设计范围，请提供单一平面辅助区域');
    const outline=traceBorder(main.list,points);
    const bounds=[0,1].map(i=>outline.map(p=>p[i]));
    const size=bounds.map(coords=>round(Math.max(...coords)-Math.min(...coords)));
    if(custom){
      const [u,v]=bounds.map(coords=>Math.min(...coords));
      if(size.some(n=>n<1||n>1000)||Math.max(...size)>20*Math.min(...size)||outline.length>4096)
        throw Error('请选取 1 至 1000 mm 的平整设计面');
      center.addScaledVector(x,(u+size[0]/2)/1000).addScaledVector(y,-(v+size[1]/2)/1000);
      return {source:'picked',board:size,size,outline:outline.map(([a,b])=>[round(a-u),round(b-v)]),
        triangles:new Set(main.list.map(t=>t.start))};
    }
    const trianglesOnSurface=new Set(main.list.map(t=>t.start));
    if(helper){
      // A hollow box can have another upward-facing panel behind its lid.
      // Never project onto that second panel, side walls or the liner.
      trianglesOnSurface.clear();
      const g=part.geometry, pos=g.attributes.position;
      for(let i=0;i<(g.index?.count??pos.count);i+=3){
        let aligned=true;
        for(let j=0;j<3;j++){
          p.fromBufferAttribute(pos,g.index?g.index.getX(i+j):i+j);
          if(Math.abs(p.sub(center).dot(z))>.00001){aligned=false;break;}
        }
        if(aligned) trianglesOnSurface.add(i);
      }
      if(!trianglesOnSurface.size) throw Error('设计区域没有相应的外表面');
    }
    return {source:helper?'named':'auto',board:[w,h],size,outline,triangles:trianglesOnSurface};
  }

  function resolveRegions(root,faces,helpers=namedRegions(root)) {
    for(const [side,face] of Object.entries(faces)){
      try {face.region=designRegion(face,helpers[side]);}
      catch(error){throw Error(regionName(side)+'：'+error.message);}
    }
    return faces;
  }

  // Intersect with the original boundary, never expand into embossed trim.
  // Four margins in millimetres, measured from the full artboard.
  function frontWindow(region,margins) {
    if(!Array.isArray(margins) || margins.length!==4 ||
      margins.some(v=>!Number.isFinite(v) || v<0 || v>1000 || Math.abs(v*100-Math.round(v*100))>1e-6))
      throw Error('留白请输入非负毫米数，最多两位小数');
    const [top,right,bottom,left]=margins,[w,h]=region.board;
    if(w-left-right<1 || h-top-bottom<1) throw Error('留白过大，设计区域宽高至少为 1 mm');
    let outline=region.outline;
    const round=v=>Math.round(v*1000)/1000;
    for(const [axis,edge,sign] of [[0,left,1],[0,w-right,-1],[1,top,1],[1,h-bottom,-1]]){
      const next=[];
      let previous=outline.at(-1),crossings=0;
      for(const point of outline){
        const a=sign*(previous[axis]-edge),b=sign*(point[axis]-edge);
        if((a<0)!==(b<0)){
          const t=a/(a-b);
          next.push(point.map((v,i)=>round(previous[i]+t*(v-previous[i]))));
          crossings++;
        }
        if(b>=0) next.push(point);
        previous=point;
      }
      if(crossings>2) throw Error('边界可能被分割，请调整留白或使用模型中的正面设计区域');
      outline=next.filter((p,i)=>String(p)!==String(next[(i+1)%next.length]));
      if(outline.length<3) throw Error('留白已超出设计范围');
    }
    const size=[0,1].map(axis=>{
      const values=outline.map(p=>p[axis]);
      return round(Math.max(...values)-Math.min(...values));
    });
    if(size.some(v=>v<1)) throw Error('设计区域宽高至少为 1 mm');
    return {...region,outline,size,source:'manual'};
  }

  return { REGION_NAMES, MAX_INNERS, regionName, guideKey, namedRegions, boxPanels, designRegion, resolveRegions, frontWindow };
}
