(function () {
    if (app.documents.length && (app.documents.length!==1 || app.activeDocument.pageItems.length!==0 || !app.activeDocument.saved || app.activeDocument.layers.length!==1)) return "STOP: close working documents first";
    var original = app.documents.length ? app.activeDocument : null;
    var count=app.documents.length, d=null, active=null, preview="", notes=[];
    function ok(v,msg) { if (!v) throw Error(msg); }
    function call(action,id,data) {
        var a=SJText.call(action,id,data).split("|");
        ok(a[0]!=="error",action+": "+decodeURIComponent(a[1]||""));
        return a;
    }
    function box(layer,w,h,x,y) {
        var p=layer.pathItems.rectangle(y,x,w,h);
        p.stroked=false; p.filled=true;
        var c=new RGBColor();c.red=160;c.green=10;c.blue=20;
        p.fillColor=c;
        return p;
    }
    function selectOne(p) {d.selection=null; p.selected=true;}
    try {
        $.evalFile(new File(new File($.fileName).parent.parent.fsName+"/panel/host.jsx"));
        d=app.documents.add(DocumentColorSpace.RGB,660,480);
        var src=d.activeLayer, p=box(src,260,110,78,375);
        var other=box(src,55,25,100,356);
        other.opacity=55;
        selectOne(p);
        var view=d.activeView, v=[view.zoom,view.centerPoint.join(),d.selection[0].uuid,d.activeLayer.name].join("|");
        var a=call("prepare"), file=File(decodeURIComponent(a[2]));
        ok(app.activeDocument===d && app.documents.length===count+1 &&
            [view.zoom,view.centerPoint.join(),d.selection[0].uuid,d.activeLayer.name].join("|")===v,"workspace changed");
        preview=a[1];
        ok(a[0]==="image" && file.exists && d.selection.length===1,"preview failed");
        notes.push("bytes="+file.length);
        if ($.global.sjOcrTestPng) file.copy($.global.sjOcrTestPng);
        call("release",a[1]);
        ok(!file.exists,"preview not released");
        ok(call("verify",a[1])[0]==="ok","fresh preview");
        var payload="121212|MicrosoftYaHei|"+encodeURIComponent("包装文字 A+B (1)")+",0,0.1,0.2,0.8,0.4,0|ABC,1,0.85,0.25,0.92,0.9,-90";
        var bad=SJText.call("restore",a[1],payload+"|bad,2,0,0,0,0,0");
        ok(bad.indexOf("error|")===0 && d.layers.length===1, "partial output");
        selectOne(p);
        var placed=call("restore",a[1],payload),layer=d.layers[0];
        ok(placed[1]==="2" && layer.textFrames.length===2 && src.pageItems.length===2,"layer");
        for(var i=0;i<2;i++){
            var t=layer.textFrames[i],g=t.geometricBounds;
            var e=t.contents==="ABC"?[299,347.5,317.2,276]:[104,353,286,331];
            for(var j=0;j<4;j++) ok(Math.abs(g[j]-e[j])<0.6,"position "+t.contents+" "+g.join(","));
            notes.push(t.contents+" box="+g.join(","));
        }
        ok(SJText.call("restore",a[1],payload).indexOf("error|")===0,"replay");
        selectOne(p);
        a=call("prepare"); preview=a[1];call("release",a[1]); p.translate(10,0);
        ok(SJText.call("verify",a[1]).indexOf("error|")===0,"moved before upload");
        ok(SJText.call("restore",a[1],payload).indexOf("error|")===0,"moved");
        selectOne(p);
        other.selected=true;
        a=call("prepare"); preview=a[1];call("release",a[1]);
        ok(call("restore",a[1],payload)[1]==="2","multi selection");
        if ($.global.sjOcrSample) {
            var photo=src.placedItems.add();
            photo.file=File($.global.sjOcrSample);
            photo.width=320;photo.height=320;photo.position=[40,405];
            selectOne(photo);
            a=call("prepare"); preview=a[1];
            file=File(decodeURIComponent(a[2]));
            notes.push("sample bytes="+file.length);
            call("release",preview);
            ok(!file.exists,"sample preview not released");
            // Reference box of the title in the 800 x 800 SJ1983 test image.
            call("restore",a[1],"121212|MicrosoftYaHei|"+encodeURIComponent("大红袍")+",0,0.5125,0.125,0.795,0.21625,0");
            var title=d.layers[0].textFrames[0].geometricBounds;
            var expected=[204,365,294.4,335.8];
            for(var k=0;k<4;k++) ok(Math.abs(title[k]-expected[k])<0.6,"sample position "+title.join(","));
            notes.push("sample title="+title.join(","));
        }
        var text=src.textFrames.add(); text.contents="Native 20";text.position=[45,80];
        selectOne(text);a=call("prepare");
        ok(a[0]==="text"&&a[2]==="Native%2020","native selection");
        call("restore",a[1],"121212||Edited,0");
        ok(text.contents==="Native 20"&&d.layers[0].textFrames[0].contents==="Edited","native edit");
        notes.push("fonts="+(call("fonts").length-1));
        notes.push("OK");
    } catch (e) {notes.push("FAIL "+e.message+" @"+e.line);}
    finally {
        if(preview) SJText.call("release",preview);
        if(d) d.close(SaveOptions.DONOTSAVECHANGES);
        if(original) original.activate();
        notes.push("restored="+(app.documents.length===count));
    }
    return notes.join("; ");
})();
