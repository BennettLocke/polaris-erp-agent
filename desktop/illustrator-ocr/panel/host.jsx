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
    function capture(s) {
        var b = s.rect, w = b[2]-b[0], h = b[1]-b[3];
        var dpi = Math.min(1200, 72 * 2000 / Math.max(w,h));
        check(dpi >= 1 && Math.min(w,h)*dpi / 72 >= 4, "选区过窄或过大，请分区识别");
        var tmp = null, ui = app.userInteractionLevel;
        try {
            app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS;
            // A scratch document excludes overlapping, unselected artwork and leaves the source untouched.
            tmp = app.documents.add(s.doc.documentColorSpace, Math.max(2,w), Math.max(2,h));
            var a = tmp.artboards[0].artboardRect;
            for (var i = 0; i < s.items.length; i++) {
                var orig = s.items[i], box = bounds(orig);
                var copy = orig.duplicate(tmp.layers[0], ElementPlacement.PLACEATEND);
                var after = bounds(copy);
                copy.translate(a[0]+box[0]-b[0]-after[0], a[1]+box[1]-b[1]-after[1]);
            }
            var opts = new ImageCaptureOptions();
            opts.resolution = dpi;
            opts.antiAliasing = true;
            opts.transparency = true;
            opts.matte = false;
            var target = new File(Folder.temp.fsName + "/sj-ocr-" + s.id + ".png");
            check(!target.exists, "预览文件冲突，请重试");
            preview = target;
            tmp.imageCapture(preview, [a[0],a[1],a[0]+w,a[1]-h], opts);
            check(preview.exists && preview.length > 0, "未生成选区预览");
        } finally {
            try { if (tmp) tmp.close(SaveOptions.DONOTSAVECHANGES); }
            finally { app.userInteractionLevel = ui; s.doc.activate(); }
        }
    }
    function prepare() {
        state = null;
        clearPreview();
        var s = inspect(), data = [];
        s.id = String(new Date().getTime()) + "-" + Math.floor(Math.random()*1000000000);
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
    function restoreLine(layer, s, parts, font, color) {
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
        return s;
    }
    function restore(id, payload) {
        var s=verifySelection(id);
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
            for (var i=0;i<rows.length;i++) restoreLine(layer,s,rows[i].split(","),font,color);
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
            if (action==="verify") { verifySelection(id); return "ok"; }
            if (action==="release" && state && state.id===id) { clearPreview(); return "ok"; }
            if (action==="restore") return restore(id,payload);
            throw Error("任务已失效");
        } catch(e) { return "error|"+encodeURIComponent(e.message); }
        finally { app.coordinateSystem=old; }
    }
    return {call:call};
})();
