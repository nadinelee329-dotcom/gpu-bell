"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),path=require("node:path"),vm = require("node:vm");
const root=path.join(__dirname,"../extension");
const src=file=>fs.readFileSync(path.join(root,file),"utf8");
function mocks(user={uuid:"demo-1",nickname:"Demo user"}){
 const log=[], storage={token:"MOCK",user:JSON.stringify(user)};
 const page=vm.createContext({document:{querySelector:()=>null,querySelectorAll:()=>[]}, AbortSignal,
  location:{origin:"https://www.autodl.com",pathname:"/market/list"},
  localStorage:{getItem:k=>storage[k]},
  fetch:async(url,opts)=>{
    log.push({url,opts});
    if(url.endsWith("region/tag"))return {json:async()=>({code:"OK",data:[{visible:"all",used_for:"all",region_sign:["nm-A1"]}]})};
    if(url.endsWith("price/preview"))return {json:async()=>({code:"Success",data:{origin_price:5880}})};
    return {json:async()=>({code:"Success",data:{list:[{machine_id:10,secret:"no",gpu_name:"A800-80GB",
      gpu_idle_num:1,max_instance_num:8,binding_instance_num:0}],result_total:1}})};
  }
 });
 vm.runInContext(src("request.js"),page);
 return {log,storage,page,run:page.marketRequest,inspect:()=>page.marketRequest({inspect:true})};
}
test("manifest uses only user-selected tab and scripting",()=>{
 const m=JSON.parse(src("manifest.json"));
 assert.deepEqual(m.permissions,["activeTab","scripting"]);assert(!m.host_permissions&&!m.content_scripts);
});
test("preview is local, masked and free of session tokens",async()=>{
 const p=mocks();
 const preview=await p.inspect();
 assert.equal(preview.code,"Success");
 assert.equal(preview.label,"D•••r");
 assert(!JSON.stringify(preview).includes("MOCK"));
 assert(!JSON.stringify(preview).includes("Demo user"));
 assert.equal(p.log.length,0);
});
test("missing binding or same nickname with a new identity blocks every endpoint",async()=>{
 const p=mocks();
 const {account}=await p.inspect();
 p.storage.user=JSON.stringify({uuid:"demo-2",nickname:"Demo user"});
 for (const endpoint of ["user/machine/list","order/price/preview","autodl/region/tag"]) {
   assert.equal((await p.run({endpoint})).code,"AccountChanged");
   assert.equal((await p.run({endpoint,account})).code,"AccountChanged");
 }
 assert.equal(p.log.length,0);
});
test("switching subaccounts pauses even when the parent ID stays the same",async()=>{
 const p=mocks({id:123,sub_name:"team-A"});
 const {account}=await p.inspect();
 p.storage.user=JSON.stringify({id:123,sub_name:"team-B"});
 assert.equal((await p.run({endpoint:"user/machine/list",account})).code,"AccountChanged");
 assert.equal(p.log.length,0);
});
test("a new nickname alone does not invalidate the same account",async()=>{
 const p=mocks({id:77}), {account,label}=await p.inspect();
 assert.equal(label,"");
 p.storage.user=JSON.stringify({id:77,nickname:"Renamed"});
 assert.equal((await p.run({endpoint:"user/machine/list",account})).code,"Success");
 assert.equal(p.log.length,1);
});
test("navigation, verification or missing login prevent all requests",async()=>{
 const p=mocks();
 const {account}=await p.inspect();
 const read=()=>p.run({endpoint:"user/machine/list",account});
 p.page.location.pathname="/login";assert.equal((await read()).code,"WrongPage");
 p.page.location.pathname="/market/list";
 p.page.document.querySelector=()=>({getBoundingClientRect:()=>({height:100})});
 assert.equal((await read()).code,"Captcha");
 p.page.document.querySelector=()=>null;
 p.storage.token="";assert.equal((await read()).code,"NotLoggedIn");
 p.storage.token="MOCK";p.storage.user="{}";assert.equal((await read()).code,"NotLoggedIn");
 assert.equal(p.log.length,0);
});
test("ignores in-flight responses when switched or signed out",async()=>{
 for(const change of [{user:'{"uuid":"demo-2"}'},{token:""}]){
   const p=mocks(), {account}=await p.inspect();
   const result=p.run({endpoint:"user/machine/list",account});
   Object.assign(p.storage,change);
   const reply=await result;
   assert.equal(reply.code,"AccountChanged");assert(!reply.data);
 }
});
test("cannot initiate orders or read other account data",async()=>{
 const p=mocks();
 for(const endpoint of ["order/instance/create/payg","order/instance/clone/payg","instance","image/private/get"])
   await assert.rejects(p.run({endpoint,body:{}}));
 assert.equal(p.log.length,0);
});
test("market results contain only stock fields",async()=>{
 const p=mocks(), {account}=await p.inspect();const r=await p.run({endpoint:"user/machine/list",body:{},account});
 assert.equal(r.data.list[0].machine_id,10);assert(!r.data.list[0].secret);assert(!JSON.stringify(r).includes("MOCK"));
 assert.equal(p.log[0].url,"https://www.autodl.com/api/v1/user/machine/list");
});
test("one A800 only, area, minimum, price, dedup and zero stock",async()=>{
 const ctx=vm.createContext({}); const Inventory=vm.runInContext(src("inventory.js")+";Inventory",ctx);
 const h={machine_id:"1",gpu_name:"A800-80GB",region_sign:"nm-A1",on_line:1,gpu_idle_num:1,max_instance_num:8,binding_instance_num:7};
 let rows=[h,h,{...h,machine_id:"2",gpu_name:"H800-80GB"},{...h,machine_id:"3",rent_mode:"Base2"},{...h,machine_id:"4",region_sign:"test"}];
 const inv=new Inventory(async(e,b)=>{
  
  if(e==="autodl/region/tag")return [{region_sign:["nm-A1"],used_for:"all",visible:"all"}];
  if(e==="user/machine/list"){assert.equal(b.region_sign_list[0],"nm-A1");assert.equal(b.gpu_idle_num,0);return {list:rows}}
  if(e==="order/price/preview"){assert.equal(b.num,1);return {origin_price:5880}}
  assert.fail(e);
 });
 assert.equal((await inv.scan()).length,1);assert.match(await inv.price(h),/5.88/);
 rows=[{...h,gpu_idle_num:0}];assert.equal((await inv.scan()).length,0); rows=[];await assert.rejects(inv.scan());
});

function buildControls(){
 const html=src("connect.html");
 const elements=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],{}]));
 const labels=[...html.matchAll(/type="checkbox" value="([^"]+)"( checked)?/g)].map(m=>({value:m[1],checked:!!m[2]}));
 elements.options={querySelectorAll:()=>labels,append:node=>labels.push(node.input)};
 elements.custom.value="";
 const document={body:{dataset:{}},getElementById:id=>elements[id],createElement:()=>({append(input){this.input=input}})};
 return {document,elements,labels};
}
function simulateCycle({latency=220, errorCode=null, priceError=null, stock=false}={}){
 const state={time:0,next:null,delay:null,prices:0,rows:[],rings:0};
 const script=vm.createContext({
   location:{hash:"#42"},document:buildControls().document,
   window:{},setInterval:()=>{},clearTimeout:()=>{state.next=null},
   performance:{now:()=>state.time},setTimeout:(cb,ms)=>{state.next=cb;state.delay=ms},
   Inventory:class{
     constructor(call){this.call=call;this.scanned=58}
     async scan(){state.time+=latency;if(errorCode)await this.call("user/machine/list",{});return stock?[{machine_id:"x",gpu_name:"A800-80GB",gpu_idle_num:1}]:[]}
     async price(){state.prices++;if(priceError)await this.call("order/price/preview",{});return "5.88"}
   },
   chrome:{
    tabs:{getCurrent:async()=>({id:24}),update:async(id,opts)=>{if(opts.active)state.rings++}},
    action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},
    scripting:{executeScript:async({args:[req]})=>[{result:req.inspect?{code:"Success",account:"demo"}:{code:errorCode||priceError}}]}
   },marketRequest:()=>{}
 });
 vm.runInContext(src("panel.js"),script);
 script.window.renderStatus=row=>state.rows.push(row);
 state.first=vm.runInContext(src("connect.js"),script).then(()=>script.window.monitorAction("confirm"));
 return state;
}
test("5 s from start, accounting for scan time",async()=>{
 const s=simulateCycle();await s.first;assert.equal(s.delay,4780);
 await s.next();assert.equal(s.rows.at(-1).rounds,2);assert.equal(s.delay,4780);
});
test("slow requests do not overlap or trigger a burst",async()=>{
 const s=simulateCycle({latency:7700});await s.first;assert.equal(s.delay,5000);
});
test("rate limit, challenges, and account change pause silently",async()=>{
 for (const errorCode of ["HTTP429","Captcha","AuthorizeFailed","AccountChanged","TooManyRequests"]){
 const s=simulateCycle({errorCode});await s.first;assert.equal(s.rows.at(-1).phase,"paused");assert.equal(s.next,null);assert.equal(s.rings,0);
 }
 const s=simulateCycle({stock:true,priceError:"HTTP429"});await s.first;assert.equal(s.rows.at(-1).phase,"paused");assert.equal(s.next,null)
});
test("stable stock does not repeat price lookups or alerts",async()=>{
 const s=simulateCycle({stock:true});await s.first;await s.next();await s.next();assert.equal(s.prices,1);assert.equal(s.rings,1);
});

// Run the actual panel, inventory and request logic against an in-memory market.
async function dashboard(p){
 const {elements,document,labels}=buildControls();
 const state={next:null,focus:0,tones:0};
 const context=vm.createContext({
  location:{hash:"#42"},document,
  window:{close(){state.closed=true}},setInterval(){},clearTimeout(){state.next=null},
  performance:{now:()=>0},setTimeout(cb){state.next=cb},
  AudioContext:class{
   state="running";currentTime=0;
   createOscillator(){return {frequency:{},connect:g=>g,start(){state.tones++},stop(){}}}
   createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){}}}
  },
  chrome:{
   tabs:{getCurrent:async()=>({id:24}),update:async(id,opts)=>{if(opts.active)state.focus++}},
   action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},
   scripting:{executeScript:async({target,func,args})=>{
     assert.equal(target.tabId,42);assert.equal(func,p.run);
     return [{result:await func(...args)}];
   }}
  },marketRequest:p.run
 });
 for(const file of ["panel.js","inventory.js","connect.js"]) await vm.runInContext(src(file),context);
 return {elements,state,labels,click:id=>elements[id].onclick(),phase:()=>context.document.body.dataset.phase};
}
test("confirmation gates real inventory, quote, sound and all subsequent rounds",async()=>{
 const p=mocks(), ui=await dashboard(p);
 assert.equal(ui.phase(),"confirm");assert.equal(ui.elements.confirm.hidden,false);
 assert.equal(ui.state.next,null);assert.equal(p.log.length,0);
 await ui.click("retry");assert.equal(p.log.length,0);
 await ui.click("confirm");
 assert.equal(ui.phase(),"found");assert.equal(ui.elements.confirm.hidden,true);
 assert.equal(ui.state.tones,3);assert.equal(ui.state.focus,1);
 assert.equal(p.log.length,3);
 assert(!p.log[0].opts.headers);assert.equal(p.log[0].opts.credentials,"omit");
 await ui.state.next();assert.equal(ui.state.tones,3);assert.equal(p.log.length,4);
 p.storage.user='{"uuid":"demo-2"}';
 await ui.state.next();assert.equal(ui.phase(),"paused");assert.equal(ui.state.next,null);
 await ui.click("retry");assert.equal(ui.phase(),"paused");assert.equal(p.log.length,4);
 assert.equal(ui.state.tones,3);
});
test("changed account before the confirmation click cannot inherit approval",async()=>{
 const p=mocks(), ui=await dashboard(p);
 p.storage.user='{"uuid":"demo-2"}';
 await ui.click("confirm");await ui.click("retry");
 assert.equal(ui.phase(),"paused");assert.equal(ui.state.next,null);assert.equal(p.log.length,0);
 assert.equal(ui.state.tones,0);
});
test("retry from missing login only previews, cancellation does not query",async()=>{
 const p=mocks();p.storage.token="";
 const ui=await dashboard(p);
 assert.equal(ui.phase(),"paused");assert.equal(ui.elements.retry.textContent,"重新检查账号");
 p.storage.token="MOCK";
 await ui.click("retry");assert.equal(ui.phase(),"confirm");
 await ui.click("stop");assert(ui.state.closed);assert.equal(ui.state.next,null);assert.equal(p.log.length,0);
});
test("each new dashboard requires separate confirmation",async()=>{
 const p=mocks();
 const first=await dashboard(p);
 await first.click("confirm");await first.click("stop");
 const count=p.log.length;
 const second=await dashboard(p);
 assert.equal(second.phase(),"confirm");assert.equal(second.state.next,null);assert.equal(p.log.length,count);
});

function availableMarket(names){
 const p=mocks();
 const stock=new Map(names.map((name,i)=>[name,{gpu_name:name,region_sign:name==="A800-80GB"?"nm-A1":"west-B",
   machine_id:i+1,gpu_idle_num:0,on_line:1,max_instance_num:8,binding_instance_num:0}]));
 const queries=[];
 p.page.fetch=async(url,opts)=>{
   p.log.push({url,opts});
   const ok=data=>({json:async()=>({code:"Success",data})});
   if(url.endsWith("/region/tag"))return ok([{region_sign:["nm-A1","west-B","west-B"],visible:"all",used_for:"all"},
       {region_sign:["private"],visible:"org",used_for:"all"}]);
   if(url.endsWith("/price/preview"))return ok({origin_price:8000});
   if(!url.endsWith("/machine/list"))throw Error("unexpected request");
   const b=JSON.parse(opts.body);queries.push(b);
   const list=[...stock.values()].filter(h=>b.gpu_type_name.includes(h.gpu_name) &&
     b.region_sign_list.includes(h.region_sign) && h.gpu_idle_num>=b.gpu_idle_num);
   return ok({list,result_total:list.length});
 };
 p.page.document.querySelectorAll=()=>[...names.map(n=>({innerText:n+" (0/8)"})),{innerText:"全部"},{innerText:"标签"}];
 return {...p,stock,queries};
}
test("market checkbox labels supplement presets without duplicate suggestions",async()=>{
 const p=availableMarket(["A800-80GB","RTX 4090","V100-SXM2-32GB"]);
 const ui=await dashboard(p);
 assert.equal(ui.labels.filter(i=>i.value==="RTX 4090").length,1);
 assert(ui.labels.some(i=>i.value==="V100-SXM2-32GB"));
 assert(!ui.labels.some(i=>i.value==="全部"));
 assert.deepEqual(ui.labels.filter(i=>i.checked).map(i=>i.value),["A800-80GB"]);
 assert.equal(p.log.length,0);
});
test("multi-model monitor rings when a second model appears, reprices and deduplicates",async()=>{
 const p=availableMarket(["A800-80GB","RTX 4090","RTX 5090"]);
 p.stock.get("RTX 4090").gpu_idle_num=3;
 p.stock.get("RTX 5090").gpu_idle_num=5;
 const ui=await dashboard(p);
 ui.labels.find(i=>i.value==="RTX 4090").checked=true;
 await ui.click("confirm");
 assert.equal(ui.phase(),"found");assert.equal(ui.state.tones,3);
 assert.deepEqual(p.queries[0].gpu_type_name,["A800-80GB","RTX 4090"]);
 assert.deepEqual(p.queries[0].region_sign_list,["nm-A1","west-B"]);
 assert.equal(ui.elements.available.textContent,"RTX 4090 × 3");assert.equal(ui.elements.price.textContent,"¥8 / 小时");
 await ui.state.next();assert.equal(ui.state.tones,3);
 p.stock.get("A800-80GB").gpu_idle_num=1;
 await ui.state.next();assert.equal(ui.state.tones,6);
 assert.match(ui.elements.machine.textContent,/A800/);assert.match(ui.elements.price.textContent,/高于/);
 assert.match(ui.elements.available.textContent,/RTX 4090 × 3/);assert.match(ui.elements.available.textContent,/A800-80GB × 1/);
 await ui.state.next();assert.equal(ui.state.tones,6);
 p.stock.get("RTX 4090").gpu_idle_num=0;
 await ui.state.next();assert.equal(ui.state.tones,6);
 p.stock.get("RTX 4090").gpu_idle_num=1;
 await ui.state.next();assert.equal(ui.state.tones,9);assert.match(ui.elements.machine.textContent,/RTX 4090/);
});
test("empty choice is blocked locally, manual names are trimmed and deduplicated",async()=>{
 const p=availableMarket(["Test GPU 48G","RTX 5090"]);
 const ui=await dashboard(p);
 ui.labels.forEach(i=>i.checked=false);
 await ui.click("confirm");
 assert.equal(ui.phase(),"confirm");assert.equal(p.log.length,0);assert(ui.elements.inputError.textContent);
 ui.elements.custom.value=" Test GPU 48G，rtx 5090, RTX 5090 ";
 await ui.click("confirm");
 assert.deepEqual(p.queries[0].gpu_type_name,["Test GPU 48G","RTX 5090"]);
 assert.equal(ui.phase(),"waiting");assert.equal(ui.state.tones,0);
 const n=p.queries.length;await ui.state.next();assert.equal(p.queries.length,n+1);
});
test("an unknown name pauses instead of falsely showing zero stock, editable in place",async()=>{
 const p=availableMarket(["RTX 5090"]);
 const ui=await dashboard(p);
 ui.labels.forEach(i=>i.checked=false);
 ui.elements.custom.value="GPU 0000";
 await ui.click("confirm");assert.equal(ui.phase(),"paused");assert.equal(ui.state.next,null);
 assert.match(ui.elements.detail.textContent,/GPU 0000/);
 const n=p.log.length;
 await ui.click("edit");assert.equal(ui.phase(),"confirm");assert.equal(p.log.length,n);
 ui.elements.custom.value="";
 ui.labels.find(i=>i.value==="RTX 5090").checked=true;
 p.stock.get("RTX 5090").gpu_idle_num=2;
 await ui.click("confirm");assert.equal(ui.phase(),"found");assert.equal(ui.state.tones,3);
 await ui.click("edit");assert.equal(ui.state.next,null);assert.equal(ui.phase(),"confirm");
});
test("large markets stop paging after finding all models and label partial counts",async()=>{
 const Inventory=vm.runInNewContext(src("inventory.js")+";Inventory");
 const host={gpu_name:"RTX 4090",machine_id:"sample",gpu_idle_num:3,on_line:1,max_instance_num:8,binding_instance_num:0,region_sign:"west-B"};
 const pages=[];
 const inv=new Inventory(async (e,b)=>{
   if(e==="autodl/region/tag")return [{region_sign:["west-B"],visible:"all",used_for:"all"}];
   pages.push(b.page_index);return {list:[host],result_total:200};
 });
 assert.equal((await inv.scan(["RTX 4090"])).length,1);assert(inv.partial);
 assert.deepEqual(pages,[1]);
});
test("GPU Bell branding matches in the extensions list, toolbar, header and tab",()=>{
 const brand="GPU Bell";
 const manifest=JSON.parse(src("manifest.json"));
 assert.equal(manifest.name,brand);
 assert.equal(manifest.short_name,brand);
 assert.equal(manifest.action.default_title,brand);
 assert(src("connect.html").includes("<title>"+brand+"</title>"));
 assert(src("connect.html").includes("</svg>"+brand+"</div>"));
 const {document}=buildControls(), window={};
 vm.runInNewContext(src("panel.js"),{document,window,setInterval(){}});
 for (const phase of ["login","confirm","checking","waiting","found","paused"]){
   window.renderStatus({phase,free:1});
   assert(document.title.endsWith(brand));
 }
});
