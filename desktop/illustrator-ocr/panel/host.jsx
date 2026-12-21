// Runs only in Illustrator. Strings crossing the CEP bridge are URI-encoded fields.
var SJText = (function () {
    var state = null, preview = null;
    function check(ok, message) { if (!ok) throw Error(message); }
    function clearPreview() {
        if (preview && preview.exists) check(preview.remove(), "临时预览仍被占用，请重试");
        preview = null;
    }
    function bounds(item) {
        if (item.typename === "GroupItem" && item.clipped) {
            for (var i = 0; i < item.pageItems.length; i++) {
                var p = item.pageItems[i];
                if (p.clipping || (p.typename === "CompoundPathItem" && p.pathItems.length && p.pathItems[0].clipping))
                    return p.geometricBounds;
            }
        }
        return item.visibleBounds;
    }
    function inspect() {
        check(app.documents.length, "请先打开文档");
        var d = app.activeDocument, selection = d.selection;
        check(selection && !selection.typename && selection.length, "请用选择工具选中图片、轮廓或文字对象");
        check(selection.length <= 400, "选中的路径太多，请先将本款图案编组");
        var list = [], ids = [], r = [Infinity, -Infinity, -Infinity, Infinity], live = true;
        for (var i = 0; i < selection.length; i++) {
            var item = selection[i], b = bounds(item);
            check(item.uuid && b && !item.guides, "选区含辅助线或不支持的对象");
            var record = [item.uuid], mat = item.matrix;
            for (var j = 0; j < 4; j++) {
                record.push(Math.round(b[j] * 1000));
                r[j] = j === 0 || j === 3 ? Math.min(r[j], b[j]) : Math.max(r[j], b[j]);
            }
            if (mat) record.push(mat.mValueA, mat.mValueB, mat.mValueC, mat.mValueD);
            if (item.typename === "TextFrame") record.push(encodeURIComponent(item.contents));
            else live = false;
            if (item.typename === "PlacedItem") {
                var f = item.file;
                check(f && f.exists, "链接图片已丢失");
                record.push(f.fsName, f.length, String(f.modified));
            }
            ids.push(record.join("|"));
            list.push(item);
        }
        check(r[2] - r[0] > 0.01 && r[1] - r[3] > 0.01, "选区没有可识别的面积");
        return {doc:d, items:list, signature:ids.join("\n"), rect:r, live:live};
    }
    function capture(s, pixels) {
        var b = s.rect, w = b[2]-b[0], h = b[1]-b[3];
        var dpi = Math.min(1200, 72 * 2000 / Math.max(w,h));
        check(pixels || (dpi >= 1 && Math.min(w,h)*dpi / 72 >= 4), "选区过窄或过大，请分区识别");
        var ui = app.userInteractionLevel;
        try {
            app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS;
            var target = new File(Folder.temp.fsName + "/sj-ocr-" + s.id + ".png");
            check(!target.exists, "预览文件冲突，请重试");
            preview = target;
            var opts = new ExportOptionsPNG24();
            opts.horizontalScale = pixels ? pixels[0]*100/w : dpi*100/72;
            opts.verticalScale = pixels ? pixels[1]*100/h : dpi*100/72;
            opts.artBoardClipping = false;
            opts.antiAliasing = true;
            opts.transparency = true;
            // A bounds-only capture would include overlapping, unselected artwork.
            s.doc.exportSelectionAsPNG(preview,opts);
            check(preview.exists && preview.length > 0, "无法导出选区，请检查素材或先编组");
            check(app.activeDocument===s.doc && inspect().signature===s.signature, "选区已改变，请重新获取");
        } finally {
            app.userInteractionLevel = ui;
        }
    }
    function checkImage(s) {
        var item=s.items[0], m=item.matrix;
        check(s.items.length===1 && (item.typename==="PlacedItem" || item.typename==="RasterItem"),
              "请用直接选择工具选中一张链接图或嵌入位图");
        check(item.editable && !item.locked && !item.hidden, "图片不可编辑，请先解锁");
        check(m && Math.abs(m.mValueB)<0.00001 && Math.abs(m.mValueC)<0.00001,
              "旋转或倾斜的图片暂不支持直接替换");
        var parent=item.parent;
        while (parent && parent.typename==="GroupItem") {
            check(!parent.clipped, "请先在剪切蒙版外处理单张图片");
            parent=parent.parent;
        }
        check(item.opacity===100 && item.blendingMode===BlendModes.NORMAL, "请选用正常混合、100% 不透明度的图片");
        var g=item.geometricBounds;
        for (var i=0;i<4;i++) check(Math.abs(g[i]-s.rect[i])<0.05,"请先移除图片外观效果");
        return item;
    }
    function imageSource(s) {
        var item=checkImage(s), file;
        if (item.typename==="PlacedItem") {
            file=item.file;
            check(/\.(png|jpe?g|webp)$/i.test(file.name),"链接图请选择 PNG、JPG 或 WebP");
            check(item.matrix.mValueA>0 && item.matrix.mValueD<0, "镜像图片请先嵌入后处理");
        } else {
            var b=item.boundingBox;
            var pixels=[Math.round(b[2]-b[0]),Math.round(b[1]-b[3])];
            check(Math.min(pixels[0],pixels[1])>=16 && Math.max(pixels[0],pixels[1])<=2160,
                  "嵌入位图需在 16 至 2160 像素范围内");
            capture(s,pixels);
            file=preview;
        }
        s.output=new File(Folder.temp.fsName+"/sj-enhanced-"+s.id+".png");
        check(!s.output.exists,"临时文件冲突，请重新获取");
        return ["source",s.id,encodeURIComponent(file.fsName),encodeURIComponent(s.output.fsName),
                item.typename==="PlacedItem"?"linked":"embedded"].join("|");
    }
    function prepare(upscale) {
        state = null;
        clearPreview();
        var s = inspect(), data = [];
        s.id = String(new Date().getTime()) + "-" + Math.floor(Math.random()*1000000000);
        if (upscale) {
            try {
                var source=imageSource(s);
                state=s;
                return source;
            } catch(e) { clearPreview(); throw e; }
        }
        if (s.live) {
            for (var i=0; i<s.items.length; i++) data.push(encodeURIComponent(s.items[i].contents));
        } else {
            try { capture(s); }
            catch (e) { clearPreview(); throw e; }
            data.push(encodeURIComponent(preview.fsName));
        }
        state = s;
        return [s.live ? "text" : "image", s.id].concat(data).join("|");
    }
    function restoreBlock(layer,s,rows,font,color) {
        if (rows.length===1) return restoreLine(layer,s,rows[0].split(","),font,color);
        check(!s.live && rows.length<=300,"分组无效");
        var l=1, r=0, t=1, bottom=0, contents=[], totalHeight=0;
        for (var i=0;i<rows.length;i++) {
            var fields=rows[i].split(","), text=decodeURIComponent(fields[0]).replace(/\r?\n/g,"\r");
            var x=Number(fields[2]), y=Number(fields[3]), x2=Number(fields[4]), y2=Number(fields[5]);
            check(x>=0 && x<x2 && x2<=1 && y>=0 && y<y2 && y2<=1 && Number(fields[6])===0,"分段位置或角度无效");
            check(text.replace(/\s/g,"").length && text.length<=1000,"请检查空白或过长文字");
            l=Math.min(l,x); r=Math.max(r,x2); t=Math.min(t,y); bottom=Math.max(bottom,y2);
            totalHeight+=y2-y;
            contents.push(text);
        }
        // One text assignment and one style for the entire paragraph. Preserve hard returns.
        var textBlock=contents.join("\r");
        check(textBlock.split("\r").length<=400,"段落过长，请拆分后还原");
        var lineHeight=totalHeight/rows.length;
        var spacing=((bottom-t)/lineHeight-1)/(rows.length-1);
        var leading=24*Math.min(4,Math.max(1,spacing));
        restoreLine(layer,s,[encodeURIComponent(textBlock),0,l,t,r,bottom,0],font,color,leading);
    }
    function restoreLine(layer, s, parts, font, color, leading) {
        var txt = decodeURIComponent(parts[0]), index = Number(parts[1]);
        check(txt.replace(/\s/g,"").length && txt.length <= 12000, "请检查空白或过长文字");
        if (s.live) {
            var dup = s.items[index].duplicate(layer, ElementPlacement.PLACEATEND);
            if (dup.contents !== txt) dup.contents = txt;
            return;
        }
        var x1=Number(parts[2]), y1=Number(parts[3]), x2=Number(parts[4]), y2=Number(parts[5]), angle=Number(parts[6]);
        check(x1>=0 && x1<x2 && x2<=1 && y1>=0 && y1<y2 && y2<=1 && Math.abs(angle)<=180, "文字位置或旋转角度无效");
        var b=s.rect, width=b[2]-b[0], height=b[1]-b[3];
        var w=width*(x2-x1), h=height*(y2-y1), cx=b[0]+width*(x2+x1)/2, cy=b[1]-height*(y2+y1)/2;
        var t = layer.textFrames.add();
        t.contents = txt.replace(/\r?\n/g,"\r");
        var attrs = t.textRange.characterAttributes;
        attrs.size = 24;
        attrs.fillColor = color;
        if (font) attrs.textFont = font;
        if (leading) {
            attrs.autoLeading=false;
            attrs.leading=leading;
        }
        var g = t.geometricBounds;
        check(g[2]>g[0] && g[1]>g[3], "无法计算文本框尺寸");
        // Fit the text's local axes before rotation. Keep the center in document coordinates.
        var vertical = Math.abs(angle) === 90;
        var rad = angle * Math.PI / 180;
        var tw = vertical ? h : w, th = vertical ? w : h;
        if (!vertical && angle !== 0) {
            var aspect = (g[2]-g[0])/(g[1]-g[3]);
            th = Math.min(w/(aspect*Math.abs(Math.cos(rad))+Math.abs(Math.sin(rad))),
                          h/(aspect*Math.abs(Math.sin(rad))+Math.abs(Math.cos(rad))));
            tw = th*aspect;
        }
        t.resize(100*tw/(g[2]-g[0]), 100*th/(g[1]-g[3]));
        if (angle) t.rotate(angle);
        g = t.geometricBounds;
        t.translate(cx-(g[0]+g[2])/2, cy-(g[1]+g[3])/2);
    }
    function verifySelection(id) {
        var s=state;
        check(s && id===s.id, "选区预览已失效，请重新获取");
        var current=inspect();
        check(current.doc===s.doc && current.signature===s.signature, "文档、选区或位置已改变，请重新获取选区");
        if (s.output) checkImage(current);
        return s;
    }
    function replaceImage(id,mode) {
        var s=verifySelection(id);
        check(s.output && s.output.exists && (mode==="keep" || mode==="replace"),"高清图不可用，请重新预览");
        var original=s.items[0], b=s.rect, group=null, inserted=null;
        var ui=app.userInteractionLevel;
        try {
            app.userInteractionLevel=UserInteractionLevel.DONTDISPLAYALERTS;
            // Embed in an isolated group; the temporary link must never survive the operation.
            group=original.parent.groupItems.add();
            group.move(original,ElementPlacement.PLACEBEFORE);
            var link=group.placedItems.add();
            link.file=s.output;
            link.embed();
            check(group.pageItems.length===1 && group.pageItems[0].typename==="RasterItem" &&
                  group.pageItems[0].embedded,"无法嵌入高清图，原图未改动");
            inserted=group.pageItems[0];
            inserted.move(original,ElementPlacement.PLACEBEFORE);
            group.remove(); group=null;
            inserted.name=(original.name || "图片")+" · 高清";
            inserted.width=b[2]-b[0]; inserted.height=b[1]-b[3];
            inserted.position=[b[0],b[1]];
            var after=inserted.geometricBounds;
            for (var i=0;i<4;i++) check(Math.abs(b[i]-after[i])<0.05,"高清图与原图位置不符，已停止");
            if (mode==="keep") original.hidden=true;
            else original.remove();
            state=null;
            return "done|1";
        } catch(e) {
            if (inserted) try { inserted.remove(); } catch(ignore) {}
            if (group) try { group.remove(); } catch(ignore2) {}
            try { original.selected=true; } catch(ignore3) {}
            throw e;
        } finally { app.userInteractionLevel=ui; }
    }
    function restore(id, payload) {
        var s=verifySelection(id);
        check(!s.output,"请重新获取文字选区");
        var rows=payload.split("|"), rgb=rows.shift(), name=decodeURIComponent(rows.shift());
        check(rows.length && rows.length<=400, "请勾选要还原的文字");
        check(/^[\da-fA-F]{6}$/.test(rgb), "请选择有效颜色");
        var color=new RGBColor(), font=null;
        color.red=parseInt(rgb.slice(0,2),16);
        color.green=parseInt(rgb.slice(2,4),16);
        color.blue=parseInt(rgb.slice(4,6),16);
        if (!s.live && name) {
            try { font=app.textFonts.getByName(name); }
            catch (_) { throw Error("未安装所选字体，请改用其他字体"); }
        }
        var old=s.doc.activeLayer, layer=s.doc.layers.add();
        try {
            layer.name="AI 识别文字";
            for (var i=0;i<rows.length;i++) restoreBlock(layer,s,rows[i].split(";"),font,color);
        } catch (e) {
            layer.remove();
            s.doc.activeLayer=old;
            throw e;
        }
        state=null;
        return "done|"+rows.length;
    }
    function fonts() {
        var found = [];
        for (var i=0; i<app.textFonts.length; i++) {
            var f=app.textFonts[i];
            if (f.name) found.push(encodeURIComponent(f.name)+","+encodeURIComponent(f.family+" "+f.style));
        }
        return "fonts|"+found.join("|");
    }
    function call(action,id,payload) {
        var old=app.coordinateSystem;
        try {
            app.coordinateSystem=CoordinateSystem.DOCUMENTCOORDINATESYSTEM;
            if (action==="fonts") return fonts();
            if (action==="prepare") return prepare();
            if (action==="upscale") return prepare(true);
            if (action==="replaceImage") return replaceImage(id,payload);
            if (action==="verify") { verifySelection(id); return "ok"; }
            if (action==="release" && state && state.id===id) { clearPreview(); return "ok"; }
            if (action==="restore") return restore(id,payload);
            throw Error("任务已失效");
        } catch(e) { return "error|"+encodeURIComponent(e.message); }
        finally { app.coordinateSystem=old; }
    }
    return {call:call};
})();
