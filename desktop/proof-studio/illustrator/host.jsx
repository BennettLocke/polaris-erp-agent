// Illustrator ExtendScript (ES3). Existing SJ1045 notes remain readable.
var SJBZProof = (function () {
    #include "regions.jsxinc"
    #include "model-template.js"
    var boundaryLayer="SJ1045 · 设计边界（不印刷）";
    var mm = 72/25.4;
    var base = "SJ1045 · 盒色参考（不印刷）", prefix = "SJBZ1|";
    var tag = /\[\[SJ1045:(grain|uv)\]\]/g;
    function check(ok, message) { if (!ok) throw new Error(message); }
    function proofRoot(){
        var roaming=typeof $!=="undefined" && $.getenv && $.getenv("APPDATA");
        return new Folder((roaming || Folder.userData.fsName)+"/SJBZ-Proof");
    }
    function modelFolder(){return new Folder(proofRoot().fsName+"/models");}
    function template(id,mode,bag) {
        var regions=sjRegions, name="喜悦 · 半斤", shared=true, stem="SJ1045", clips=3;
        if(id && id!=="xiyue"){
            check(/^[0-9a-f]{64}$/.test(id),"模型编号无效");
            var dir=modelFolder(), file=new File(dir.fsName+"/"+id+".txt");
            var model=new File(dir.fsName+"/"+id+".glb");
            check(dir.exists && model.exists && file.exists,"模型已缺失："+id.substring(0,6)+"，请从网站重新选盒或恢复原稿缓存");
            check(!dir.alias && !model.alias && !file.alias,"模型库不支持快捷方式");
            check(file.length<4000000,"模型模板过大");
            file.encoding="UTF-8";
            check(file.open("r"),"无法读取模型模板");
            var parsed;
            try {parsed=sjParseTemplate(file.read());} finally {file.close();}
            name=parsed.name; clips=parsed.clips; shared=parsed.shared; regions=parsed.regions;
            // A renamed copy of the same GLB must reopen an existing proof.
            stem="SJ · "+id.substring(0,6);
        } else {id="xiyue";mode="shared";}
        var mapped=parsed && parsed.mapped;
        if(mapped){
            check(!mode || mode==="mapped","请重新选择网站画板");
            mode="mapped";
        }
        mode=mode||(shared?"shared":"individual");
        check(mapped || mode==="individual" || (mode==="shared" && shared),"小盒尺寸或轮廓不同，请使用独立设计");
        var count=mapped?0:regions.length-2,boards=[],keys=[],labels=[];
        if(mode==="shared") regions=regions.slice(0,3);
        for(var k=0;k<regions.length;k++){
            var key=sjBoardKey(k), title, label;
            if(mapped){
                key=regions[k].key;
                title=regions[k].label;
                label=title+"设计区域";
            } else if(key==="front"){
                title="正面（外盖）"; label="正面设计区域";
            } else if(key==="back"){
                title="背面（盒底）"; label="背面设计区域";
            } else if(mode==="shared"){
                title="小盒子（共用）"; label="小盒子设计区域";
            } else {
                title="小盒子"+(k-1); label="小盒子设计区域"+(k-1);
            }
            keys.push(key);
            labels.push(label);
            boards.push(stem+" · "+title);
        }
        var bagStart=boards.length;
        if(bag){
            check(bag==="shared" || bag==="individual","提袋选项无效");
            var region=sjBagRegion(parsed && parsed.bag,regions[0].board);
            regions=regions.slice(0);
            for(var n=0;n<(bag==="shared"?1:2);n++){
                var side=n?"背面":"正面";
                if(bag==="shared")side="（正反共用）";
                regions.push(region);
                keys.push(n?"bagBack":"bagFront");
                labels.push("提袋"+side+"设计区域");
                boards.push(stem+" · 提袋"+side);
            }
        }
        return {id:id,mode:mode,shared:shared,name:name,clips:clips,count:count,faceCount:mapped?parsed.faceCount:0,boards:boards,keys:keys,labels:labels,regions:regions,
            site:parsed && parsed.site,bagStart:bagStart,bag:bag,bagRaw:parsed && parsed.bag,bagSuffix:bag?"|bag:"+bag:"",
            suffix:id==="xiyue"?"":"|"+id+"|"+mode};
    }
    function models(report){
        var dir=modelFolder(),files=dir.exists?dir.getFiles():[],items=[];
        if(!files) return report?"ERR|无法列出本机模型库":"";
        for(var i=0;i<files.length;i++){
            var filename=files[i].name;
            if(!/^[0-9a-f]{64}\.txt$/.test(filename)) continue;
            var id=filename.substring(0,64);
            try {
                var t=template(id);
                var row=[id,encodeURIComponent(t.name),t.count,Number(t.shared),t.regions[0].board.join(" × "),t.count?t.regions[2].board.join(" × "):"",t.clips];
                if(t.faceCount || t.bagRaw)row.push(t.faceCount,t.boards.length);
                if(t.bagRaw)row.push(t.bagRaw);
                if(report && t.site) row[10]="site";
                items.push(row.join("|"));
            } catch(e){
                if(report) items.push("ERR|"+encodeURIComponent(id.substring(0,6)+"："+e.message));
            }
        }
        return (report?"SJM1\n":"")+items.join("\n");
    }
    function skuSuffix(key){
        if(!key) return "";
        check(/^[1-9]\d{0,15}$/.test(key),"无效的商品颜色编号");
        return "|sku:"+key;
    }
    function layout(d){
        var bg;
        try {bg=d.layers.getByName(base);} catch(ignored){}
        check(bg && bg.pathItems.length>=1 && bg.pathItems[0].note.indexOf(prefix)===0,"请先新建或打开肆计包装打样文件");
        var fields=bg.pathItems[0].note.substring(prefix.length).split("|");
        var sku="";
        if(/^sku:[1-9]\d{0,15}$/.test(fields[fields.length-1])) sku=fields.pop().substring(4);
        var bag="";
        if(/^bag:(shared|individual)$/.test(fields[fields.length-1])) bag=fields.pop().substring(4);
        check(fields.length===3 || fields.length===4 || (fields.length===6 && fields[4] && fields[5]),"打样模板标识不完整");
        var t=template(fields[4],fields[5],bag);
        t.sku=sku;
        return t;
    }
    function rgb(hex) {
        var c = new RGBColor();
        c.red = parseInt(hex.substr(1,2),16);
        c.green = parseInt(hex.substr(3,2),16);
        c.blue = parseInt(hex.substr(5,2),16);
        return c;
    }
    // Store height in hundredths of a millimetre, independently of gloss.
    function params(color, grain, gloss, height) {
        check(/^#[a-f0-9]{6}$/i.test(color) && /^\d{1,3}$/.test(grain) && grain<=100 && /^\d{1,3}$/.test(gloss) && gloss<=100, "请检查色值和工艺强度");
        if(height===undefined){
            height=Number(gloss)===0?0:52;
            gloss=Number(gloss)===0?0:20;
        }
        check(/^\d{1,2}$/.test(height) && height<=52,"UV 厚度应为 0 至 0.52 mm");
        return [color.toUpperCase(),Number(grain),Number(gloss),Number(height)].join("|");
    }
    function settings(d) {
        var fields=validate(d).pathItems[0].note.substring(prefix.length).split("|");
        return params(fields[0],fields[1],fields[2],fields[3]);
    }
    function validate(d) {
        var t=layout(d);
        check(d.artboards.length===t.boards.length && d.documentColorSpace===DocumentColorSpace.RGB, "请保留原打样画板和 RGB 色彩模式");
        // 1.5.0 on Illustrator 30 gave both built-in boards the shared-box title.
        var legacy="SJ1045 · 小盒子（共用）";
        var legacyHalf=t.id==="xiyue" && d.artboards[0].name===legacy && d.artboards[1].name===legacy;
        for (var i=0; i<t.boards.length; i++) {
            var b=d.artboards[i], r=b.artboardRect, size=t.regions[i].board;
            check((legacyHalf || b.name===t.boards[i]) && Math.abs(r[2]-r[0]-size[0]*mm)<.1 && Math.abs(r[1]-r[3]-size[1]*mm)<.1, "请保留原画板："+t.boards[i]+" "+size.join(" × ")+" mm");
        }
        var bg;
        try { bg=d.layers.getByName(base); } catch(e) {}
        check(bg && bg.pathItems.length===t.boards.length, "缺少盒色参考图层");
        return bg;
    }
    function current() {
        check(app.documents.length,"请先新建打样文件");
        var d=app.activeDocument;
        validate(d);
        return d;
    }
    function update(d, config, sku) {
        var bg=validate(d);
        var t=layout(d),note=prefix+config+t.suffix+t.bagSuffix+skuSuffix(sku);
        if (bg.pathItems[0].note===note) return;
        bg.locked=false;
        try {
            for(var i=0;i<bg.pathItems.length;i++){
                var p=bg.pathItems[i];
                p.fillColor=rgb((p.name==="SJBZ:bag" && t.bag && t.regions[t.bagStart].color)||config.split("|")[0]);
            }
            bg.pathItems[0].note=note;
        } finally { bg.locked=true; }
    }
    function mark(item, mode) {
        item.note = (item.note||"").replace(tag,"")+(mode ? "[[SJ1045:"+mode+"]]" : "");
    }
    function effect(item) {
        var m=/\[\[SJ1045:(grain|uv)\]\]/.exec(item.note||"");
        return m ? m[1] : "";
    }
    function markSelection(d, mode) {
        var sel=d.selection;
        check(sel && sel.length && sel.typename!=="TextRange","请使用选择工具选中图案或文字对象");
        for(var i=0;i<sel.length;i++) {
            var p=sel[i];
            check(p.editable && !p.clipping && p.parent.typename!=="CompoundPathItem","请选择可编辑的完整对象");
        }
        for(i=0;i<sel.length;i++) {
            mark(sel[i],mode);
            clearChildren(sel[i]);
        }
        var label="普通图案";
        if(mode==="uv") label="立体 UV";
        if(mode==="grain") label="底纹";
        return sel.length+" 个对象已设为"+label;
    }
    function clearChildren(item) {
        if(item.typename!=="GroupItem") return;
        var a=item.pageItems;
        for(var i=0;i<a.length;i++) {
            if(effect(a[i])) mark(a[i],"");
            clearChildren(a[i]);
        }
    }
    function sample(d,layer,index,bagKey,name) {
        var match=/【([^】]{1,4})】/.exec(name);
        var brand=match?match[1]:(name.indexOf("喜悦")>=0?"喜悦":"茗茶");
        var r=d.artboards[index].artboardRect, x=r[0], y=r[1];
        var w=r[2]-x,h=y-r[3], unit=Math.min(w/350,h/223);
        x+=(w-unit*350)/2; y-=(h-unit*223)/2;
        w=unit*350;
        var cream=rgb("#FFF1D5"), light=rgb("#FFD49F");
        function line(parent, points, width, color) {
            var path=parent.pathItems.add(), coords=[];
            for(var j=0;j<points.length;j++) coords.push([x+unit*points[j][0],y-unit*points[j][1]]);
            path.setEntirePath(coords);
            path.filled=false; path.stroked=true; path.strokeColor=color; path.strokeWidth=width*unit;
            return path;
        }
        function label(str, cy, size, track, mode) {
            var t=layer.textFrames.add(), a=t.textRange.characterAttributes;
            t.contents=str; a.size=size*unit; a.tracking=track; a.fillColor=cream;
            try { a.textFont=app.textFonts.getByName("KaiTi"); } catch(e) {}
            t.position=[x+(w-t.width)/2,y-cy*unit];
            if(mode) mark(t,mode);
            t.name=str;
            return t;
        }
        if(bagKey){
            label(bagKey==="bagBack"?"武夷岩茶":brand,75,36,90,"uv");
            label("W U Y I    R O C K    T E A",127,6,70,"");
            for(var m=0;m<6;m++)mark(line(layer,[[0,143+m*3],[350,143+m*3]],1,light),"grain");
            return;
        }
        if(index>=2){
            label(brand,27,75,70,"uv");
            label("茶 · "+(index-1),142,34,70,"grain");
            return;
        }
        var motif=layer.groupItems.add(); motif.name="底纹 · 山岚";
        for(var k=0;k<30;k++) {
            var pts=[];
            for(var n=0;n<=100;n++){
                var xx=n*3.5;
                pts.push([xx,147+k*2.9+13*Math.sin(xx*.031+k*.028)+5*Math.cos(xx*.068-k*.045)]);
            }
            line(motif,pts,.75,light);
        }
        mark(motif,"grain");
        label(index?"武夷岩茶":brand,index?68:48,index?19:44,index?120:50,"uv");
        label(index?"特 级    ·    肉 桂":"武  夷  岩  茶",index?101:113,7,110,"");
        label(index?"净含量  250 g":"W U Y I     R O C K     T E A",index?125:134,4.3,90,"");
        var trim=layer.groupItems.add(); trim.name="立体 UV · 线饰";
        line(trim,[[135,37],[169,37]],.48,light);
        line(trim,[[181,37],[215,37]],.48,light);
        line(trim,[[171,37],[175,33],[179,37],[175,41],[171,37]],.65,light);
        mark(trim,"uv");
    }
    function contour(d,i,t,ring) {
        var rect=d.artboards[i].artboardRect, path=[], points=ring||t.regions[i].outline;
        for(var j=0;j<points.length;j++)
            path.push([rect[0]+points[j][0]*mm,rect[1]-points[j][1]*mm]);
        return path;
    }
    function drawRing(overlay,d,i,t,ring,hole) {
        var p=overlay.pathItems.add();
        p.setEntirePath(contour(d,i,t,ring)); p.closed=true;
        p.name=t.labels[i]+(hole?" 排除区 "+hole:""); p.note="SJBZ1:region";
        p.filled=false; p.stroked=true;
        p.strokeColor=rgb(hole?"#FF783D":"#00E8F5"); p.strokeWidth=.32*mm;
        p.strokeDashes=[2*mm,1*mm];
        p.selected=false;
    }
    function showBoundary(d,toggle) {
        validate(d);
        var overlay, active=d.activeLayer,t=layout(d);
        try { overlay=d.layers.getByName(boundaryLayer); } catch(e) {}
        var count=t.boards.length;
        for(var a=0;a<t.boards.length;a++) count+=(t.regions[a].holes||[]).length;
        if(overlay){
            check(overlay.pathItems.length===count && overlay.pathItems[0].note==="SJBZ1:region","请检查同名设计边界图层");
            overlay.locked=false;
            try {
                overlay.visible=toggle ? !overlay.visible : true;
                if(overlay.visible) overlay.zOrder(ZOrderMethod.BRINGTOFRONT);
            } finally {overlay.locked=true;}
        } else {
            overlay=d.layers.add(); overlay.name=boundaryLayer; overlay.printable=false;
            try {
                for(var i=0;i<t.boards.length;i++){
                    var rings=[t.regions[i].outline].concat(t.regions[i].holes||[]);
                    for(var j=0;j<rings.length;j++)drawRing(overlay,d,i,t,rings[j],j);
                }
            } finally {overlay.locked=true; d.activeLayer=active;}
        }
        return overlay.visible;
    }
    function create(config, demo, id, mode, sku, bag) {
        var colorKey=skuSuffix(sku);
        var t=template(id,mode,bag), size=t.regions[0].board;
        var d=app.documents.add(DocumentColorSpace.RGB,size[0]*mm,size[1]*mm), r=d.artboards[0].artboardRect;
        var left=r[0],top=r[1],x=left,y=top,bottom=top;
        var bg=d.layers[0]; bg.name=base; bg.printable=false;
        for(var i=0;i<t.boards.length;i++){
            size=t.regions[i].board;
            var w=size[0]*mm,h=size[1]*mm;
            if(i===2 || i===t.bagStart || x+w>left+1050*mm){x=left;y=bottom-20*mm;}
            if(i) d.artboards.add([x,y,x+w,y-h]);
            bottom=Math.min(bottom,y-h);x+=w+20*mm;
            d.artboards[i].name=t.boards[i]; r=d.artboards[i].artboardRect;
            var rect=bg.pathItems.rectangle(r[1],r[0],w,h);
            if(i>=t.bagStart)rect.name="SJBZ:bag";
            rect.filled=true; rect.fillColor=rgb(t.regions[i].color||config.split("|")[0]); rect.stroked=false;
        }
        bg.pathItems[0].note=prefix+config+t.suffix+t.bagSuffix+colorKey;
        bg.locked=true;
        var layer=d.layers.add(); layer.name="设计稿";
        if(demo) for(i=0;i<t.boards.length;i++) sample(d,layer,i,i>=t.bagStart?t.keys[i]:"",t.name);
        showBoundary(d,false);
        d.selection=null;
        d.artboards.setActiveArtboardIndex(0);
        app.executeMenuCommand("fitall");
        return d;
    }
    function appendBag(d,bag) {
        var old=layout(d), bg=validate(d), config=settings(d);
        check(!old.bag && bag,"当前稿件已包含提袋或未选择提袋设计");
        var t=template(old.id,old.mode,bag), start=t.bagStart;
        var active=d.activeLayer, first=bg.pathItems[0], prior=first.note;
        showBoundary(d,false);
        var overlay=d.layers.getByName(boundaryLayer), paths=overlay.pathItems.length;
        var x=Infinity,y=Infinity,i;
        for(i=0;i<start;i++){
            var rect=d.artboards[i].artboardRect;
            x=Math.min(x,rect[0]); y=Math.min(y,rect[3]);
        }
        y-=20*mm;
        bg.locked=false;
        overlay.locked=false;
        try {
            for(i=start;i<t.boards.length;i++){
                var region=t.regions[i], w=region.board[0]*mm,h=region.board[1]*mm;
                d.artboards.add([x,y,x+w,y-h]);
                d.artboards[i].name=t.boards[i];
                var paper=bg.pathItems.rectangle(y,x,w,h);
                paper.name="SJBZ:bag";paper.filled=true;paper.stroked=false;
                paper.fillColor=rgb(region.color||config.split("|")[0]);
                drawRing(overlay,d,i,t,region.outline,0);
                x+=w+20*mm;
            }
            first.note="";
            bg.pathItems[0].note=prefix+config+t.suffix+t.bagSuffix+skuSuffix(old.sku);
            validate(d);
        } catch(error){
            while(overlay.pathItems.length>paths)overlay.pathItems[0].remove();
            while(bg.pathItems.length>start)bg.pathItems[0].remove();
            while(d.artboards.length>start)d.artboards[d.artboards.length-1].remove();
            first.note=prior;
            throw error;
        } finally {bg.locked=true;overlay.locked=true;d.activeLayer=active;}
        d.artboards.setActiveArtboardIndex(start);
        app.executeMenuCommand("fitall");
    }
    function write(file, value) {
        file.encoding="UTF-8";
        check(file.open("w"),"预览目录不可写");
        try { check(file.write(value),"写入预览失败"); } finally { file.close(); }
    }
    // Only retire completed local render caches, never AI documents or unrelated files.
    function trimPreviews(root) {
        var dirs=root.getFiles(function(f){return f instanceof Folder && !f.alias && /^\d{13}$/.test(f.name);});
        dirs.sort(function(a,b){return Number(b.name)-Number(a.name);});
        for(var i=4;i<dirs.length;i++) {
            var dir=dirs[i], file=new File(dir.fsName+"/proof.txt");
            if(!file.exists || file.alias || !file.open("r")) continue;
            var data=file.read(); file.close();
            if(!/^SJBZ[1234]\|/.test(data) || data.split("|")[1]!==dir.name) continue;
            var list=dir.getFiles();
            for(var j=0;j<list.length;j++) {
                var entry=list[j];
                if(entry instanceof File && !entry.alias && /^(front|back|bagFront|bagBack|sheet[1-9]\d?|inner[1-9]\d*)-(art|grain|uv|auto-\d{1,5})\.png$/.test(entry.name)) entry.remove();
            }
            if(dir.getFiles().length===1) {file.remove();dir.remove();}
        }
    }
    // Work only on the off-board copies. Keep the original blend/opacity out
    // of the exported silhouette; the proof compositor applies it once.
    function classify(item, inherited, entries) {
        if(item.hidden) return;
        if(item.typename==="PathItem" && (item.guides || item.clipping)) return;
        var mode=effect(item)||inherited;
        item.locked=false;
        if(mode==="uv" || inherited==="uv"){
            mode="uv";
            if(inherited.indexOf("auto-")===0)
                item.opacity=item.opacity*Number(inherited.substring(5))/10000;
        } else {
            if(inherited.indexOf("auto-")===0) mode=inherited;
            if(item.blendingMode===BlendModes.MULTIPLY){
                var outer=mode.indexOf("auto-")===0 ? Number(mode.substring(5)) : 10000;
                mode="auto-"+Math.round(outer*item.opacity/100);
                item.blendingMode=BlendModes.NORMAL;
                item.opacity=100;
            }
        }
        if(item.typename==="GroupItem"){
            var items=item.pageItems;
            var first=entries.length;
            for(var j=0;j<items.length;j++) classify(items[j],mode,entries);
            if(first===entries.length) return;
            mode=entries[first].mode;
            for(j=first+1;j<entries.length;j++) if(entries[j].mode!==mode) return;
            entries.length=first;
        }
        entries.push({item:item,mode:mode,visible:true});
    }
    function copyLayer(layer,group,entries,dx,dy) {
        if(!layer.visible || !layer.printable || layer.name===base || layer.name===boundaryLayer) return;
        var items=layer.pageItems;
        for(var i=0;i<items.length;i++) {
            var src=items[i];
            if(src.hidden || src.parent.typename!=="Layer" || src.guides) continue;
            var item=src.duplicate(group,ElementPlacement.PLACEATEND);
            item.locked=false;
            item.translate(dx,dy);
            classify(item,"",entries);
        }
        for(i=0;i<layer.layers.length;i++) copyLayer(layer.layers[i],group,entries,dx,dy);
    }
    function exportSheets(d,out,progress) {
        validate(d);
        var t=layout(d), passes=["art","grain","uv"], names=t.keys, opts=new ImageCaptureOptions();
        opts.antiAliasing=true; opts.transparency=true; opts.matte=false;
        var initial=d.artboards.getActiveArtboardIndex(), active=d.activeLayer, temp=null;
        var layers=[], levels=[], known={}, sel=d.selection;
        check(!sel || (sel.typename!=="TextRange" && sel.typename!=="InsertionPoint"),"请先结束文字编辑，再同步预览");
        for(var j=0;j<d.layers.length;j++) layers.push(d.layers[j]);
        var rects=[],left=Infinity,right=d.visibleBounds[2];
        for(j=0;j<names.length;j++){
            var rect=d.artboards[j].artboardRect;
            rects.push(rect);
            left=Math.min(left,rect[0]); right=Math.max(right,rect[2]);
        }
        var dx=right+72-left;
        try {
            temp=d.layers.add();
            temp.name="SJ1045 · 同步临时分版";
            var entries=[], group=temp.groupItems.add();
            for(j=0;j<layers.length;j++) copyLayer(layers[j],group,entries,dx,0);
            for(j=0;j<entries.length;j++){
                var mode=entries[j].mode;
                if(mode.indexOf("auto-")===0 && !known[mode]){
                    known[mode]=true;
                    levels.push(Number(mode.substring(5)));
                }
            }
            levels.sort(function(a,b){return a-b;});
            for(j=0;j<levels.length;j++) passes.push("auto-"+levels[j]);
            var mask;
            if(entries.length){
                mask=group.pathItems.add();
                mask.filled=false; mask.stroked=false;
            }
            for(var k=0;k<passes.length;k++){
                for(j=0;j<entries.length;j++){
                    var entry=entries[j], visible=passes[k]==="art" ? !entry.mode || entry.mode==="uv" : entry.mode===passes[k];
                    if(entry.visible!==visible) entry.item.hidden=!visible;
                    entry.visible=visible;
                }
                for(var i=0;i<names.length;i++){
                    var r=rects[i];
                    opts.resolution=Math.min(2400,2048*72/Math.max(r[2]-r[0],r[1]-r[3]));
                    if(mask){
                        var path=contour(d,i,t), holes=t.regions[i].holes||[];
                        // Retrace each bridge. Even-odd clipping removes the interior rings.
                        if(holes.length){
                            path.push(path[0].slice(0));
                            for(var h=0;h<holes.length;h++){
                                var ring=contour(d,i,t,holes[h]);
                                path=path.concat(ring); path.push(ring[0].slice(0)); path.push(path[0].slice(0));
                            }
                        }
                        for(var n=0;n<path.length;n++) path[n][0]+=dx;
                        mask.setEntirePath(path);
                        mask.closed=true; mask.evenodd=true;
                        if(!k && !i){mask.clipping=true; group.clipped=true;}
                    }
                    if(progress) progress(k*names.length+i+1,passes.length*names.length);
                    var png=new File(out.fsName+"/"+names[i]+"-"+passes[k]+".png");
                    d.imageCapture(png,[r[0]+dx,r[1],r[2]+dx,r[3]],opts);
                    check(png.exists && png.length>0,"分版导出失败");
                }
            }
            return levels;
        } finally {
            if(temp) temp.remove();
            if(d.activeLayer!==active) d.activeLayer=active;
            if(d.artboards.getActiveArtboardIndex()!==initial) d.artboards.setActiveArtboardIndex(initial);
            if(sel && sel.length){
                var selected=d.selection;
                if(!selected || selected.length!==sel.length) d.selection=sel;
            }
        }
    }
    function publish(d,summary) {
        var config=settings(d);
        var root=proofRoot();
        check(root.exists || root.create(),"无法创建本地预览目录");
        var revision=String(new Date().getTime()), out=new Folder(root.fsName+"/"+revision);
        check(!out.exists && out.create(),"无法创建预览版本");
        var progress=new File(root.fsName+"/progress.txt");
        function notify(step,count){
            try {write(progress,revision+"|"+step+"|"+count);} catch(ignored){}
        }
        notify(0,0);
        var levels=exportSheets(d,out,notify);
        var t=layout(d), suffix=t.suffix;
        write(new File(out.fsName+"/proof.txt"),(suffix?"SJBZ4|":"SJBZ3|")+revision+"|"+config+"|"+levels.join(",")+suffix+t.bagSuffix+skuSuffix(t.sku));
        write(new File(root.fsName+"/current.txt"),revision);
        if(summary && levels.length){
            for(var i=0;i<levels.length;i++) summary.push(levels[i]/100+"%");
        }
        try {trimPreviews(root);} catch(ignored) {}
        return revision;
    }
    function save(d, target) {
        if(!target) {
            var existing;
            try {existing=d.fullName;} catch(e) {}
            if(existing && existing.exists) { d.save(); return true; }
            if(!target) target=File.saveDialog("保存礼盒打样","Adobe Illustrator:*.ai");
        }
        if(!target) return false;
        if(!/\.ai$/i.test(target.name)) {
            target=new File(target.fsName+".ai");
            check(!target.exists,"同名文件已存在，请重新命名");
        }
        var options=new IllustratorSaveOptions();
        options.pdfCompatible=true;
        d.saveAs(target,options);
        return true;
    }
    function identity(d) {
        var name=d.name;
        try { if(d.fullName.exists) name=d.fullName.fsName; } catch(e) {}
        return encodeURIComponent(name)+":"+validate(d).pathItems[0].uuid;
    }
    function call(action,color,grain,gloss,mode,expected,height,id,design,sku,bag) {
        try {
            var d,msg="",config,rev="";
            if(action==="new" || action==="sample"){
                d=create(params(color,grain,gloss,height),action==="sample",id,design,sku,bag);
                msg="已建立 "+d.artboards.length+" 张画板";
            } else if(action==="open") {
                var file=File.openDialog("打开礼盒打样","Adobe Illustrator:*.ai");
                if(!file) return "CANCEL";
                d=app.open(file);
                validate(d);
                showBoundary(d,false);
                msg="已打开打样";
            } else {
                d=current();
                if(action!=="status" && expected!==undefined)
                    check(identity(d)===expected,"当前文件已切换，请重新聚焦面板");
                if(action==="appendBag"){
                    check(layout(d).id===id && layout(d).mode===design,"请切回原稿盒型和画板模式");
                    appendBag(d,bag);
                } else if(action==="boundary"){
                    msg=showBoundary(d,true)?"已显示设计边界":"已隐藏设计边界，仍按轮廓裁切";
                } else if(action==="mark") {
                    check(mode==="uv" || mode==="grain" || mode==="","无效工艺");
                    msg=markSelection(d,mode);
                } else if(action==="apply" || action==="preview" || action==="save"){
                    update(d,params(color,grain,gloss,height),sku);
                    msg="已应用盒色与工艺强度";
                    if(action==="save"){
                        if(!save(d)) return "CANCEL";
                        msg="已保存 AI 文件";
                    }
                } else check(action==="status","未知指令");
            }
            if(action==="preview" || action==="sample" || action==="new" || action==="open" || action==="appendBag") {
                var summary=[];
                rev=publish(d,summary);
                msg=layout(d).mode!=="mapped" && d.artboards.length===2?"正背面已同步":d.artboards.length+" 张画板已同步";
                if(summary.length) msg+=" · 自动底纹 "+(summary.length>3?summary.length+" 档":summary.join("、"));
            }
            config=settings(d).split("|");
            var t=layout(d);
            var result=["OK",config[0],config[1],config[2],msg,rev,encodeURIComponent(d.name),identity(d),config[3],t.id,t.mode];
            if(t.sku||t.bag) result.push(t.sku||"");
            if(t.bag) result.push(t.bag);
            return result.join("|");
        } catch(e) { return "ERR|"+e.message+"（"+e.line+"）"; }
    }
    return {call:call,models:models,create:create,publish:publish,exportSheets:exportSheets,validate:validate,save:save,update:update};
}());
