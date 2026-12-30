"use strict";
// Adapted from AutoDL Sentinel's market.py. No instance or order submission logic.
class Inventory {
  constructor(call) {
    this.call=call;
    this.regionExpires=0;
    this.verified=new Set();
  }
  static eligible(h,names,regions){
    if(!names.includes(h.gpu_name)) return false;
    if(h.region_sign && !regions.includes(h.region_sign)) return false;
    if(h.gpu_name==="A800-80GB" && h.region_sign && h.region_sign!=="nm-A1") return false;
    if(!(Number(h.gpu_idle_num)>=1) || [3,4,5,6].includes(Number(h.on_line))) return false;
    if(Number(h.max_instance_num)<=Number(h.binding_instance_num)) return false;
    if(h.rent_mode && Number(String(h.rent_mode).match(/\d+/)?.[0])!==1) return false;
    return !!h.machine_id;
  }
  async regions(names){
    if(Date.now()>=this.regionExpires){
      const groups=await this.call("autodl/region/tag");
      const signs=new Set();
      for(const g of Array.isArray(groups)?groups:[]){
        if(g?.visible!=="all" || g.used_for!=="all" || !Array.isArray(g.region_sign)) continue;
        for(const s of g.region_sign) if(typeof s==="string" && s.trim()) signs.add(s.trim());
      }
      if(!signs.size) throw Error("无法确认市场可用地区，请稍后重试。");
      this.signs=[...signs];
      this.verified.clear();
      this.regionExpires=Date.now()+300000;
    }
    if(names.includes("A800-80GB") && !this.signs.includes("nm-A1"))
      throw Error("无法确认 A800 专区，请核对市场或修改型号。");
    return names.length===1 && names[0]==="A800-80GB" ? ["nm-A1"] : this.signs;
  }
  async page(names,regions,idle,page){
    const data=await this.call("user/machine/list",{
      charge_type:"payg",region_sign:"",region_sign_list:regions,gpu_type_name:names,
      machine_tag_name:[],gpu_idle_num:idle,mount_net_disk:false,cpu_arch:[],chip_corp:[],
      default_order:true,page_index:page,page_size:90
    });
    if(!data || (!Array.isArray(data.list) && !(data.list===null && data.result_total===0)))
      throw Error("主机列表格式发生变化，暂停检查。");
    const rows=data.list||[], total=Number(data.result_total??rows.length);
    if(!Number.isSafeInteger(total) || total<0 || (!rows.length && (total!==0 || data.result_total==null || page>1)))
      throw Error("未能确认主机总数，已暂停。");
    return {rows,total};
  }
  async scan(names=["A800-80GB"]){
    if(!names.length) throw Error("请至少选择一种 GPU 型号。");
    const regions=await this.regions(names);
    // Keep the verified full-list path for A800. For broad searches ask for idle GPUs only.
    const fullList=names.length===1 && names[0]==="A800-80GB";
    const hits=new Map(), seen=new Set(), found=new Set();
    this.partial=false;
    for(let page=1;page<=20;++page){
      const {rows,total}=await this.page(names,regions,fullList?0:1,page);
      for(const h of rows){
        if(!names.includes(h?.gpu_name))continue;
        if(h.gpu_idle_num==null || h.gpu_idle_num==="" || !Number.isInteger(Number(h.gpu_idle_num)) || Number(h.gpu_idle_num)<0)
          throw Error("主机余量格式变化，请查看市场页。");
        this.verified.add(h.gpu_name);
        if(h.machine_id)seen.add(h.machine_id);
        if(Inventory.eligible(h,names,regions)){
          hits.set(h.machine_id,h);
          found.add(h.gpu_name);
        }
      }
      if(page*90>=total)break;
      // Stop paging a large market once every selected model has a match.
      if(!fullList && names.every(n=>found.has(n))){this.partial=true;break}
      if(page===20)throw Error("候选主机过多，请缩小型号范围后再试。");
    }
    if(fullList && !seen.size) throw Error("未能确认 A800 主机列表，已暂停，未将空响应当作零库存。");
    // A misspelled model and a sold-out model can both return zero idle machines.
    // Validate absent names on an unfiltered first page once per region-cache period.
    for(const name of names){
      if(this.verified.has(name))continue;
      const area=name==="A800-80GB"?["nm-A1"]:regions;
      const {rows}=await this.page([name],area,0,1);
      if(!rows.some(h=>h?.gpu_name===name && h.machine_id))
        throw Error("市场未返回「"+name+"」的主机。请核对完整名称后点「修改型号」。");
      this.verified.add(name);
    }
    this.scanned=seen.size;
    return [...hits.values()];
  }
  async price(host){
    const quote=await this.call("order/price/preview",{machine_id:host.machine_id,charge_type:"payg",
      duration:1,num:1,coupon_id_list:[],expand_data_disk:0});
    const value=Number(quote?.origin_price)/1000;
    const note=host.gpu_name==="A800-80GB" && value>5.88?" · 高于 ¥5.88":"";
    return Number.isFinite(value)&&value>0 ? "¥"+value+" / 小时"+note : "请在官网核对";
  }
}
