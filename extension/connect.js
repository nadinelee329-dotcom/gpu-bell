"use strict";
// Adapted from AutoDL Sentinel's extension/connect.js.
// No local server: all results stay in memory on this extension tab.
const tabId = Number(location.hash.slice(1));
const allowed = new Set(["autodl/region/tag","user/machine/list","order/price/preview"]);
let pendingAccount, account, dashboard, alarm, intervalTimer, rounds=0, running=false;
let previousModels=new Set(), names=[], inventory, editing=false;
let quote=null, soundEnabled=false;
class PauseWatch extends Error {}
const chime=async (count=1)=>{
  if(!soundEnabled) return;
  if(!alarm || alarm.state==="closed") alarm=new AudioContext();
  if(alarm.state==="suspended") alarm.resume().catch(()=>{});
  for (let n=0;n<count;n++){
    const osc=alarm.createOscillator(), gain=alarm.createGain();
    const at=alarm.currentTime+0.03+n*0.52;
    osc.type="sine";osc.frequency.value=870;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.2,at+0.015);
    gain.gain.exponentialRampToValueAtTime(0.001,at+0.4);
    osc.connect(gain).connect(alarm.destination);
    osc.start(at);osc.stop(at+0.42);
  }
};
async function runOnMarket(request){
  let result;
  try{
    const replies=await chrome.scripting.executeScript({target:{tabId},func:marketRequest,args:[request]});
    result=replies[0]?.result;
  }catch{throw Error("无法连接原标签页。请保留个人账号市场页，并从该页重新点击扩展。")}
  if(result?.code==="WrongPage") throw new PauseWatch("请在原标签页打开 AutoDL 算力市场。");
  if(result?.code==="AccountChanged") throw new PauseWatch("账号或登录状态已变化。请切回原账号后继续。要改用其他账号，请停止监控并从市场页重新打开扩展。");
  if(/429|rate.?limit|too.?many|frequen|throttl/i.test(result?.code||""))
    throw new PauseWatch("平台限制了查询频率。已停止请求，请稍后再继续。");
  if(/Captcha|Verify|Challenge|NotLoggedIn|Authorize|HTTP40[13]/i.test(result?.code||""))
    throw new PauseWatch("请到原市场页检查登录和验证状态，处理好后再试。");
  const subject=request.inspect?"账号":({"user/machine/list":"库存","autodl/region/tag":"专区","order/price/preview":"预览报价"})[request.endpoint];
  if(result?.code!=="Success") throw Error("未能读取"+subject+"（"+(result?.code||"无响应")+"），请核对登录或验证状态。");
  return result;
}
async function read(endpoint,body=null){
  if(editing || !account || !allowed.has(endpoint)) throw new PauseWatch("只读模式已阻止该操作。");
  return (await runOnMarket({endpoint,body,account})).data;
}
async function inspectAccount(){
  pendingAccount=null;
  window.renderStatus({phase:"login"});
  try{
    if(!Number.isInteger(tabId) || tabId<=0) throw Error("请从已登录的 AutoDL 市场页打开扩展。");
    const result=await runOnMarket({inspect:true});
    if(!result.account) throw Error("无法识别当前账号，请在原市场页核对。");
    showModels(result.models);
    pendingAccount=result.account;
    const label=result.label ? "当前账号「"+result.label+"」。" : "请先在原市场页核对账号。";
    window.renderStatus({phase:"confirm",message:label+"确认后开启响铃，每 5 秒检查一次余卡。切换账号会暂停监控。"});
  }catch(e){
    window.renderStatus({phase:"paused",message:e.message,unconfirmed:true});
  }
}
async function editModels(){
  clearTimeout(intervalTimer);
  account=null;
  editing=false;
  await badge("","#54645d");
  await inspectAccount();
}
async function notify(count){
  await chrome.tabs.update(dashboard.id,{active:true}).catch(()=>{});
  await chime(count).catch(()=>{});
}
async function badge(text,color){
  await chrome.action.setBadgeBackgroundColor({tabId,color}).catch(()=>{});
  await chrome.action.setBadgeText({tabId,text}).catch(()=>{});
}
async function check(){
  if(running || !account) return;
  clearTimeout(intervalTimer);
  running=true;
  const started=performance.now();
  try{
    const hits=await inventory.scan(names);
    if(editing || !account) return;
    const counts=new Map();
    for(const h of hits) counts.set(h.gpu_name,(counts.get(h.gpu_name)||0)+Number(h.gpu_idle_num));
    const arrived=hits.find(h=>!previousModels.has(h.gpu_name));
    const first=arrived||hits.find(h=>h.machine_id===quote?.id)||hits[0], found=!!first;
    if(!found || quote?.id!==first.machine_id || Date.now()>=quote?.expires) quote=null;
    const row={phase:found?"found":"waiting",seen:new Date().toTimeString().slice(0,8),rounds:++rounds,
      names,partial:inventory.partial,hosts:(inventory.partial?"≥ ":"")+hits.length,free:hits.reduce((sum,h)=>sum+Number(h.gpu_idle_num),0),
      available:found?(inventory.partial?"已发现　":"")+[...counts].map(([name,n])=>name+" × "+n).join("　·　"):"",
      machine:found?first.gpu_name+" · 主机 "+String(first.machine_id).slice(0,24):"暂无空闲主机",
      cpu:found?[first.cpu_name,first.cpu_per_gpu?first.cpu_per_gpu+" 核":""].filter(Boolean).join(" · "):"本轮核对 "+inventory.scanned+" 台候选主机",
      price:found?(quote?.text??"正在查询…"):"有卡时查询"};
    window.renderStatus(row);
    if(arrived) await notify(3);
    previousModels=new Set(counts.keys());
    await badge(found?String(row.free):"0",found?"#19744b":"#54645d");
    if(found&&!quote){
      try{row.price=await inventory.price(first)}catch(e){
        if(e instanceof PauseWatch) throw e;
        row.price="暂时无法获取，请在官网核对";
      }
      quote={id:first.machine_id,text:row.price,expires:Date.now()+60000};
    }
    // Start-to-start cadence. Never overlap or catch up missed polls.
    const elapsed=performance.now()-started;
    const delay=elapsed>=POLL_MS?POLL_MS:Math.ceil(POLL_MS-elapsed);
    window.renderStatus({...row,due:Date.now()+delay});
    if(!editing && account) intervalTimer=setTimeout(check,delay);
  }catch(e){
    if(editing || !account)return;
    window.renderStatus({phase:"paused",message:e.message});
    await badge("!","#a65d30");
    // Failures are silent. The red badge and pause panel indicate a problem.
  }finally{
    running=false;
    if(editing)await editModels();
  }
}
async function enableSound(){
  try{
    if(!alarm || alarm.state==="closed") alarm=new AudioContext();
    if(alarm.state!=="running") await alarm.resume();
    soundEnabled=alarm.state==="running";
  }catch{soundEnabled=false}
  if(soundEnabled){
    el("audioNote").textContent="响铃已开启 · 有卡响三声，查询异常仅显示文字。";
    el("sound").textContent="试听提醒";
  }else{
    el("audioNote").textContent="响铃未开启。请允许此页播放声音，再点「启用响铃」。";
    el("sound").textContent="启用响铃";
  }
}
window.monitorAction=async action=>{
  if(action==="confirm" && pendingAccount && !account){
    try{names=selectedModels()}catch(e){el("inputError").textContent=e.message;return}
    el("inputError").textContent="";
    inventory=new Inventory(read);
    previousModels.clear();
    rounds=0;
    quote=null;
    account=pendingAccount;
    pendingAccount=null;
    window.renderStatus({phase:"checking",names,rounds});
    void enableSound();
    return check();
  }
  if(action==="sound" && account) return soundEnabled ? chime(1) : enableSound();
  if(action==="edit" && account){
    editing=true;
    clearTimeout(intervalTimer);
    if(!running) return editModels();
    el("phase").textContent="当前请求结束后可修改型号";
    return;
  }
  if(action==="login") await chrome.tabs.update(tabId,{active:true});
  if(action==="stop"){ account=null; pendingAccount=null; editing=false; clearTimeout(intervalTimer); await badge("","#54645d"); window.close(); }
  if(action==="retry" && !pendingAccount) return account ? check() : inspectAccount();
};
(async()=>{
  dashboard=await chrome.tabs.getCurrent();
  await chrome.tabs.update(dashboard.id,{autoDiscardable:false}).catch(()=>{});
  await inspectAccount();
})();
