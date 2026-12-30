"use strict";
const POLL_MS=5000;
const el=id=>document.getElementById(id);
let due=0;
const states={
 login:["核对当前账号","正在读取所选市场页的登录状态。","尚未查询库存"],
 confirm:["选择要关注的 GPU","请在原市场页核对账号。","等待确认 · 尚未查询库存"],
 checking:["正在查询余卡","正在核对地区、可用主机和单卡起租条件。","核对市场"],
 waiting:["暂时没有空闲卡","所选型号有可单租的余卡时，会自动切换到此页。",`监控中 · 每 ${POLL_MS/1000} 秒检查一次`],
 found:["发现可用 GPU","请尽快在官网核对库存、价格和镜像。此提醒无法预留显卡。",`有余卡 · 每 ${POLL_MS/1000} 秒检查一次`],
 paused:["监控已暂停","请先查看 AutoDL 标签页，处理后点「继续监控」。","已暂停 · 未继续查询"]
};
function showModels(names=[]){
 const options=el("options");
 const present=new Set([...options.querySelectorAll("input")].map(i=>i.value));
 for(const name of names){
   if(present.has(name)) continue;
   const label=document.createElement("label"), input=document.createElement("input");
   label.className="option";
   input.type="checkbox";input.value=name;
   label.append(input,name);
   options.append(label);
   present.add(name);
 }
}
function selectedModels(){
 const labels=[...el("options").querySelectorAll("input")];
 const requested=labels.filter(i=>i.checked).map(i=>i.value);
 const canonical=new Map(labels.map(i=>[i.value.toLowerCase(),i.value]));
 for(const text of el("custom").value.split(/[,，、;；]/)){
   const name=text.trim().replace(/\s+/g," ");
   if(name) requested.push(canonical.get(name.toLowerCase())||name);
 }
 const names=[...new Set(requested)];
 if(!names.length) throw Error("请勾选或填写至少一种 GPU 型号。");
 if(names.some(n=>n.length>64 || !/\d/.test(n) || /[<>\x00-\x1f]/.test(n)))
    throw Error("请按市场页填写型号全名，不要包含余量数字或其他说明。");
 return names;
}
function tick(){
 const n=Math.ceil((due-Date.now())/1000);
 el("due").textContent=due?(n>0?n+" 秒":"检查中"):"—";
}
window.renderStatus=data=>{
 const phase=data.phase, [headline,detail,label]=states[phase];
 document.body.dataset.phase=phase;
 el("title").textContent=phase==="found"?"发现 "+(data.partial?"至少 ":"")+data.free+" 张空闲卡":headline;
 document.title=el("title").textContent+" | GPU Bell";
 el("detail").textContent=data.message||detail;
 el("phase").textContent=label;
 const beforeStart=phase==="login" || phase==="confirm" || !!data.unconfirmed;
 if(beforeStart) el("selection").textContent="AutoDL 算力市场　/　单卡按量";
 else if(data.names) el("selection").textContent=data.names.join("　/　")+"　·　单卡按量";
 el("picker").hidden=el("confirm").hidden=phase!=="confirm";
 el("available").hidden=!data.available;
 el("available").textContent=data.available||"";
 el("retry").hidden=phase!=="paused";
 el("retry").textContent=beforeStart?"重新检查账号":"继续监控";
 el("stop").textContent=beforeStart?"取消":"停止监控";
 for(const key of ["stats","edit","sound","audioNote","rounds"]) el(key).hidden=beforeStart;
 el("footerNote").textContent=beforeStart?"只使用选中的市场页。关闭本页后，下次使用需重新确认。":"保留本页和已连接的市场页。出现余卡会自动切到本页，不会下单。";
 for(const key of ["hosts","seen","machine","cpu","price"]) el(key).textContent=data[key]??(key==="cpu"?"":"—");
 if(data.rounds!==undefined) el("rounds").textContent="已检查 "+data.rounds+" 次";
 due=data.due||0;tick();
};
setInterval(tick,500);
for(const id of ["login","confirm","sound","retry","edit","stop"]){
 el(id).onclick=async()=>{el(id).disabled=true;try{await window.monitorAction(id)}finally{el(id).disabled=false}};
}
