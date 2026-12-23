(function () {
    if (app.documents.length && (app.documents.length!==1 || app.activeDocument.pageItems.length!==0 || !app.activeDocument.saved || app.activeDocument.layers.length!==1)) return "STOP: close working documents first";
    var count=app.documents.length, d=null, token="", result=[];
    function ok(v,msg){if(!v)throw Error(msg);}
    function call(op,id,body){
        var a=SJText.call(op,id,body).split("|");
        ok(a[0]!=="error",decodeURIComponent(a[1]||""));
        return a;
    }
    function column(x,w,lines) {
        var parts=[];
        for(var n=0;n<lines.length;n++){
            var top=0.10+n*0.13;
            parts.push([encodeURIComponent(lines[n]),n,x,top,x+(n===1?w*0.6:w),top+0.10,0].join(","));
        }
        return parts.join(";");
    }
    try {
        $.evalFile(new File(new File($.fileName).parent.parent.fsName+"/panel/host.jsx"));
        d=app.documents.add(DocumentColorSpace.RGB,660,480);
        var item=d.pathItems.rectangle(375,78,260,110);
        item.stroked=false;
        item.filled=true;
        d.selection=null;item.selected=true;
        var before=[d.activeView.zoom,d.activeView.centerPoint.join(),item.uuid].join("|");
        var a=call("prepare");
        token=a[1];call("release",token);
        ok(!File(decodeURIComponent(a[2])).exists,"temp preview");
        ok(app.activeDocument===d && app.documents.length===count+1 &&
           before===[d.activeView.zoom,d.activeView.centerPoint.join(),d.selection[0].uuid].join("|"),"workspace");
        var left=["品名：牛栏坑肉桂","配料：武夷岩茶","质量等级：一级","净含量：8.3克 × 12泡","保质期：三年","销售商：测试"];
        var right=["产地：福建","产品标准号：GB/T18745","冲泡方法：沸水冲泡","贮存方法：密封","生产日期：2025年08月08日"];
        var payload="112233|MicrosoftYaHei|"+column(0.05,0.40,left)+"|"+column(0.52,0.46,right);
        ok(call("restore",token,payload)[1]==="2","wrong frame count");
        ok(d.layers[0].textFrames.length===2,"two text frames");
        for(var i=0;i<2;i++){
            var frame=d.layers[0].textFrames[i],isLeft=frame.contents.indexOf("品名")===0;
            var expectedText=isLeft?left:right;
            ok(frame.contents===expectedText.join("\r"),"paragraphs");
            var bb=frame.geometricBounds,ref=isLeft?[91,364,195,281.5]:[213.2,364,332.8,295.8];
            for(var m=0;m<4;m++) ok(Math.abs(bb[m]-ref[m])<0.6,"group position "+bb);
            result.push("lines="+frame.contents.split("\r").length+" bounds="+bb.join(","));
        }
        result.push("OK");
    } catch(e) {result.push("FAIL "+e.message+" @"+e.line);}
    finally {
        if(token) SJText.call("release",token);
        if(d)d.close(SaveOptions.DONOTSAVECHANGES);
    }
    return result.join("; ")+"; restored="+(app.documents.length===count);
})();
