// Shared by the CEP panel and Illustrator's ES3 host. Never evaluate model data.
// Illustrator 30 associates chained ternaries differently from Chromium.
function sjBoardKey(index) {
    if(index===0) return "front";
    if(index===1) return "back";
    return "inner"+(index-1);
}

function sjParseTemplate(text) {
    function valid(ok, reason) { if (!ok) throw Error(reason || "模型模板无效"); }
    valid(typeof text==="string" && text.length<4000000);
    var rows=text.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n").replace(/\n+$/,"").split("\n");
    var head=rows.shift().split("|"), regions=[];
    var mapped=head[0]==="SJM2" && head[8]==="mapped", seen={}, used={};
    valid((mapped || head[0]==="SJM1") && head[1] && /^\d+$/.test(head[2]) && (head[3]==="0" || head[3]==="1") && rows.length>=(mapped?1:2) && rows.length<=(mapped?24:14));
    var name=decodeURIComponent(head[1]);
    valid(!/[\x00-\x1f|]/.test(name));
    for(var i=0;i<rows.length;i++){
        var row=rows[i].split("|"), w=Number(row[1]), h=Number(row[2]), path=[];
        var coords=(row[5]||"").split(",");
        var key=sjBoardKey(i), label="模型第"+(i+1)+"张画板";
        if(mapped){
            valid(/^(front|back|(?:panel|inner)[1-9]\d{0,2})$/.test(row[0]) && !used[row[0]],"设计面编号重复或无效");
            used[row[0]]=true;
            key=row[0];
        }
        valid(row[0]===key,label+"应为 "+key+"，实际为 "+(row[0]||"空"));
        valid(w>=1 && h>=1 && w<=1000 && h<=1000,label+"宽高无效："+w+" × "+h+" mm");
        valid(coords.length>=6 && coords.length%2===0,label+"轮廓坐标数量无效："+coords.length);
        for(var j=0;j<coords.length;j+=2){
            var x=Number(coords[j]),y=Number(coords[j+1]);
            valid(coords[j]!=="" && coords[j+1]!=="" && x>=0 && x<=w && y>=0 && y<=h,label+"轮廓坐标无效："+x+", "+y);
            path.push([x,y]);
        }
        var rings=row[7]?row[7].split(";"):[],holes=[];
        valid(rings.length<=12);
        for(var k=0;k<rings.length;k++){
            var hole=[], nums=rings[k].split(",");
            valid(nums.length>=6 && nums.length%2===0);
            for(var n=0;n<nums.length;n+=2){
                x=Number(nums[n]); y=Number(nums[n+1]);
                valid(nums[n]!=="" && nums[n+1]!=="" && x>=0 && x<=w && y>=0 && y<=h,label+"排除区无效");
                hole.push([x,y]);
            }
            holes.push(hole);
        }
        var region={holes:holes,board:[w,h],size:[Number(row[3]),Number(row[4])],outline:path};
        if(mapped){
            var sheet=row[8], title=decodeURIComponent(row[9]||"");
            valid(/^sheet[1-9]\d?$/.test(sheet) && title && !/[|\x00-\x1f]/.test(title));
            if(seen[sheet]){
                valid(seen[sheet].board.join(",")===region.board.join(","),"共用画板尺寸不同");
                continue;
            }
            valid(sheet==="sheet"+(regions.length+1),"网站画板顺序无效");
            region.key=sheet; region.label=title;
            seen[sheet]=region;
        }
        regions.push(region);
    }
    var site=/^[1-9]\d*$/.test(head[6]) && /^(shared|individual|mapped)$/.test(head[8]);
    return {site:site,mapped:mapped,faceCount:rows.length,name:name,clips:Number(head[2]),shared:head[3]==="1",regions:regions,bag:head[10]};
}

// Kept ES3-compatible: the CEP panel and the Illustrator host use identical millimetres.
function sjBagRegion(raw,front) {
    var fields=raw?raw.split(","):[front[0]+15,front[1]+30,50,50,50,50,""];
    if(fields.length!==7 || (fields[6] && !/^#[0-9a-f]{6}$/i.test(fields[6]))) throw Error("提袋参数无效");
    for(var i=0;i<6;i++){
        if(fields[i]==="" || !(Number(fields[i])>=0 && Number(fields[i])<=1000))throw Error("提袋尺寸无效");
        fields[i]=Number(fields[i]);
    }
    var w=fields[0],h=fields[1],t=fields[2],r=w-fields[3],b=h-fields[4],l=fields[5];
    if(r-l<1 || b-t<1)throw Error("请在网站调整提袋留白");
    return {board:[w,h],size:[Number((r-l).toFixed(2)),Number((b-t).toFixed(2))],
        outline:[[l,t],[r,t],[r,b],[l,b]],color:fields[6]};
}
