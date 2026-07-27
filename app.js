
(() => {
"use strict";
const products = window.SGD_CATALOG || [];
const meta = window.SGD_META || {};
const taxonomy = meta.taxonomy || [];
const schema = window.SGD_FACET_SCHEMA || {};
const globalFacets = window.SGD_GLOBAL_FACETS || [];

const $ = s => document.querySelector(s);
const els = {
  search: $("#searchInput"), tree: $("#categoryTree"), breadcrumbs: $("#breadcrumbs"),
  title: $("#resultTitle"), summary: $("#resultSummary"), active: $("#activeFilters"),
  facets: $("#facetContainer"), clearFilters: $("#clearFilters"), clearCategory: $("#clearCategory"),
  inStock: $("#inStockFilter"), inStockTop: $("#inStockTop"), sort: $("#sortSelect"),
  pageSize: $("#pageSizeSelect"), table: $("#resultsTable"), pagination: $("#pagination"),
  visible: $("#visibleCount"), empty: $("#emptyState"), export: $("#exportButton"),
  compare: $("#compareButton"), compareCount: $("#compareCount"), dialog: $("#compareDialog"),
  closeCompare: $("#closeCompare"), compareWrap: $("#compareTableWrap"), footer: $("#footerMeta"),
  theme: $("#themeButton")
};

const state = {
  q:"", category:null, family:null, subcategory:null, inStock:false,
  categorical:{}, numeric:{}, numericChoices:{}, sort:"relevance", page:1, pageSize:50, compare:new Set()
};
let lastFiltered = [];
let searchTimer = 0;

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const norm = s => String(s ?? "").toLowerCase().replace(/[\s\-_/.,()]+/g,"");
const number = new Intl.NumberFormat("en-US");
const money = new Intl.NumberFormat("en-US",{maximumFractionDigits:0});
const numericKey = value => {
  const n=Number(value);
  return Number.isFinite(n) ? String(Number(n.toPrecision(12))) : "";
};
const valueSearchNorm = value => String(value ?? "").toLowerCase().replace(/[µμ]/g,"u").replace(/[\s,]/g,"");

function getValue(p,key){
  if (key === "type_detail") return p.type_detail;
  if (Object.prototype.hasOwnProperty.call(p,key) && p[key] !== null && p[key] !== undefined && p[key] !== "") return p[key];
  return p.params ? p.params[key] : null;
}
function listValues(v){
  if (v === null || v === undefined || v === "") return [];
  return Array.isArray(v) ? v : [v];
}
function formatSI(value, unit=""){
  if (value === null || value === undefined || value === "") return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return esc(value);
  const a = Math.abs(n);
  const steps = [
    [1e9,"G"],[1e6,"M"],[1e3,"k"],[1,""],[1e-3,"m"],[1e-6,"µ"],[1e-9,"n"],[1e-12,"p"]
  ];
  let chosen = steps[3];
  if (a > 0){
    chosen = steps.find(([f]) => a >= f) || steps[steps.length-1];
  }
  const v = n/chosen[0];
  const digits = Math.abs(v)>=100?0:Math.abs(v)>=10?1:2;
  const rendered = digits === 0 ? v.toFixed(0) : v.toFixed(digits).replace(/\.?0+$/g,"");
  return `${rendered} ${chosen[1]}${unit}`.trim();
}
function formatFacetValue(value, facet){
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.map(v=>formatFacetValue(v,facet)).join(", ");
  if (facet?.type === "number"){
    if (facet.format === "si") return formatSI(value,facet.unit||"");
    return `${Number(value).toLocaleString()}${facet.unit ? " "+facet.unit : ""}`;
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}
function facetLabel(key){
  const all = [...globalFacets,...Object.values(schema).flat()];
  return all.find(x=>x.key===key)?.label || key.replaceAll("_"," ");
}
function currentFacetSchema(baseProducts){
  let arr = [...globalFacets];
  const specific = state.family && schema[state.family] ? schema[state.family] : [];
  arr.push(...specific);
  if (!specific.length && state.category){
    const candidates = [
      {key:"type_detail",label:"Type",type:"categorical"},
      {key:"rated_voltage_v",label:"Voltage Rating",type:"number",unit:"V",format:"si"},
      {key:"rated_current_a",label:"Current Rating",type:"number",unit:"A",format:"si"},
      {key:"rated_power_w",label:"Power Rating",type:"number",unit:"W",format:"si"},
      {key:"primary_frequency_hz",label:"Frequency",type:"number",unit:"Hz",format:"si"}
    ];
    for(const f of candidates){
      const count=baseProducts.reduce((n,p)=>n+(getValue(p,f.key)!=null?1:0),0);
      if(count>=Math.max(4,baseProducts.length*.03)) arr.push(f);
    }
  }
  const seen=new Set();
  return arr.filter(f=>!seen.has(f.key)&&seen.add(f.key));
}
function categoryMatch(p){
  if(state.category && p.category!==state.category) return false;
  if(state.family && p.family!==state.family) return false;
  if(state.subcategory && p.subcategory!==state.subcategory) return false;
  return true;
}
function searchScore(p){
  const q=state.q.trim();
  if(!q) return 0;
  const qn=norm(q), pn=norm(p.part_number), mn=norm(p.manufacturer), dn=norm(p.description);
  if(pn===qn) return 1000;
  if(pn.startsWith(qn)) return 600;
  if(pn.includes(qn)) return 420;
  if(mn===qn) return 250;
  if(mn.includes(qn)) return 180;
  if(dn.includes(qn)) return 100;
  const tokens=q.toLowerCase().split(/\s+/).filter(Boolean);
  if(tokens.length && tokens.every(t=>(`${p.part_number} ${p.manufacturer} ${p.description} ${p.package}`).toLowerCase().includes(t))) return 60;
  return -1;
}
function baseMatch(p){
  if(!categoryMatch(p)) return false;
  if(state.inStock && !(p.stock>0)) return false;
  if(state.q && searchScore(p)<0) return false;
  return true;
}
function matchesFacetFilters(p,skipKey=null){
  for(const [key,set] of Object.entries(state.categorical)){
    if(key===skipKey || !set?.size) continue;
    const vals=listValues(getValue(p,key)).map(String);
    if(!vals.some(v=>set.has(v))) return false;
  }
  for(const [key,set] of Object.entries(state.numericChoices)){
    if(key===skipKey || !set?.size) continue;
    const vals=listValues(getValue(p,key)).map(numericKey).filter(Boolean);
    if(!vals.some(v=>set.has(v))) return false;
  }
  for(const [key,r] of Object.entries(state.numeric)){
    if(key===skipKey || (!r?.min && !r?.max)) continue;
    const raw=getValue(p,key);
    const vals=listValues(raw).map(Number).filter(Number.isFinite);
    if(!vals.length) return false;
    const lo=r.min===""||r.min==null?-Infinity:Number(r.min);
    const hi=r.max===""||r.max==null?Infinity:Number(r.max);
    if(!vals.some(v=>v>=lo&&v<=hi)) return false;
  }
  return true;
}
function filterProducts(){
  const out=[];
  for(const p of products){
    if(baseMatch(p)&&matchesFacetFilters(p)) out.push(p);
  }
  const sort=state.sort;
  out.sort((a,b)=>{
    if(sort==="relevance"){
      const d=searchScore(b)-searchScore(a);
      if(d) return d;
      if((b.stock>0)!==(a.stock>0)) return (b.stock>0)-(a.stock>0);
      return b.stock-a.stock || a.part_number.localeCompare(b.part_number);
    }
    if(sort==="stock-desc") return b.stock-a.stock || a.part_number.localeCompare(b.part_number);
    if(sort==="price-asc") return a.price_amd-b.price_amd || b.stock-a.stock;
    if(sort==="price-desc") return b.price_amd-a.price_amd || b.stock-a.stock;
    return a.part_number.localeCompare(b.part_number);
  });
  lastFiltered=out;
  return out;
}
function highlight(text){
  const q=state.q.trim();
  if(!q) return esc(text);
  const safe=esc(text);
  const parts=q.split(/\s+/).filter(Boolean).map(x=>x.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
  if(!parts.length) return safe;
  return safe.replace(new RegExp(`(${parts.join("|")})`,"ig"),"<mark>$1</mark>");
}

function renderTree(){
  els.tree.innerHTML="";
  for(const cat of taxonomy){
    const node=document.createElement("div"); node.className="category-node";
    if(state.category===cat.name) node.classList.add("open");
    const btn=document.createElement("button");
    btn.className=state.category===cat.name&&!state.family?"active":"";
    btn.innerHTML=`<span class="caret">${node.classList.contains("open")?"▾":"▸"}</span><span>${esc(cat.name)}</span><span class="count">${number.format(cat.count)}</span>`;
    btn.onclick=()=>{
      if(state.category===cat.name&&!state.family){node.classList.toggle("open");btn.querySelector(".caret").textContent=node.classList.contains("open")?"▾":"▸";return}
      state.category=cat.name;state.family=null;state.subcategory=null;state.page=1;state.categorical={};state.numeric={};state.numericChoices={};update();
    };
    node.appendChild(btn);
    for(const fam of cat.families){
      const fnode=document.createElement("div");fnode.className="family";
      if(state.family===fam.name) fnode.classList.add("open");
      const fb=document.createElement("button");
      fb.className=state.family===fam.name&&!state.subcategory?"active":"";
      fb.innerHTML=`<span class="caret">${fnode.classList.contains("open")?"▾":"▸"}</span><span>${esc(fam.name)}</span><span class="count">${number.format(fam.count)}</span>`;
      fb.onclick=()=>{
        state.category=cat.name;state.family=fam.name;state.subcategory=null;state.page=1;state.categorical={};state.numeric={};state.numericChoices={};update();
      };
      fnode.appendChild(fb);
      const subs=document.createElement("div");subs.className="subcategory";
      for(const sub of fam.subcategories){
        const sb=document.createElement("button");
        sb.className=state.subcategory===sub.name?"active":"";
        sb.innerHTML=`<span></span><span>${esc(sub.name)}</span><span class="count">${number.format(sub.count)}</span>`;
        sb.onclick=()=>{state.category=cat.name;state.family=fam.name;state.subcategory=sub.name;state.page=1;state.categorical={};state.numeric={};state.numericChoices={};update()};
        subs.appendChild(sb);
      }
      fnode.appendChild(subs);node.appendChild(fnode);
    }
    els.tree.appendChild(node);
  }
}
function renderBreadcrumbs(){
  const parts=[["All products",()=>{state.category=state.family=state.subcategory=null;state.page=1;state.categorical={};state.numeric={};state.numericChoices={};update()}]];
  if(state.category) parts.push([state.category,()=>{state.family=state.subcategory=null;state.page=1;state.categorical={};state.numeric={};state.numericChoices={};update()}]);
  if(state.family) parts.push([state.family,()=>{state.subcategory=null;state.page=1;state.categorical={};state.numeric={};state.numericChoices={};update()}]);
  if(state.subcategory) parts.push([state.subcategory,null]);
  els.breadcrumbs.innerHTML="";
  parts.forEach(([label,fn],i)=>{
    if(i) els.breadcrumbs.append("›");
    if(fn){const b=document.createElement("button");b.textContent=label;b.onclick=fn;els.breadcrumbs.appendChild(b)}
    else {const s=document.createElement("span");s.textContent=label;els.breadcrumbs.appendChild(s)}
  });
}
function renderHeading(count){
  const label=state.subcategory||state.family||state.category||"All electronic components";
  els.title.textContent=label;
  const context=[];
  if(state.q) context.push(`matching “${state.q}”`);
  if(state.inStock) context.push("in stock");
  els.summary.textContent=`${number.format(count)} products${context.length?" "+context.join(", "):""}`;
}
function baseProductsForFacets(){
  return products.filter(baseMatch);
}
function facetPopulation(skipKey){
  return products.filter(p=>baseMatch(p)&&matchesFacetFilters(p,skipKey));
}
function renderFacets(){
  const base=baseProductsForFacets();
  const facets=currentFacetSchema(base);
  els.facets.innerHTML="";
  for(const facet of facets){
    const population=facetPopulation(facet.key);
    if(facet.type==="categorical"){
      const counts=new Map();
      for(const p of population){
        for(const v of listValues(getValue(p,facet.key))){
          if(v===null||v===undefined||v==="") continue;
          const s=String(v);counts.set(s,(counts.get(s)||0)+1);
        }
      }
      if(!counts.size) continue;
      const selected=state.categorical[facet.key]||new Set();
      const entries=[...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
      const wrap=document.createElement("section");wrap.className="facet";
      wrap.innerHTML=`<div class="facet-title"><span>${esc(facet.label)}</span><span class="count">${entries.length}</span></div>`;
      let search=null;
      if(entries.length>12){
        search=document.createElement("input");search.className="facet-search";search.placeholder=`Find ${facet.label.toLowerCase()}…`;wrap.appendChild(search);
      }
      const options=document.createElement("div");options.className="facet-options";
      const draw=(term="")=>{
        options.innerHTML="";
        const filtered=entries.filter(([v])=>v.toLowerCase().includes(term.toLowerCase())).slice(0,60);
        for(const [value,count] of filtered){
          const lab=document.createElement("label");lab.className="facet-option";
          const cb=document.createElement("input");cb.type="checkbox";cb.checked=selected.has(value);
          cb.onchange=()=>{
            const set=state.categorical[facet.key]||new Set();
            cb.checked?set.add(value):set.delete(value);
            state.categorical[facet.key]=set;state.page=1;update(false);
          };
          lab.append(cb);
          const tx=document.createElement("span");tx.textContent=formatFacetValue(value,facet);lab.append(tx);
          const co=document.createElement("span");co.className="facet-count";co.textContent=number.format(count);lab.append(co);
          options.append(lab);
        }
      };
      if(search) search.oninput=()=>draw(search.value);
      draw();wrap.appendChild(options);els.facets.appendChild(wrap);
    } else if(facet.selection==="values") {
      const counts=new Map();
      for(const p of population){
        for(const raw of listValues(getValue(p,facet.key))){
          const n=Number(raw);if(!Number.isFinite(n)) continue;
          const key=numericKey(n);if(!key) continue;
          const previous=counts.get(key);counts.set(key,{value:n,count:(previous?.count||0)+1});
        }
      }
      if(!counts.size) continue;
      const selected=state.numericChoices[facet.key]||new Set();
      const entries=[...counts.entries()].sort((a,b)=>a[1].value-b[1].value);
      const wrap=document.createElement("section");wrap.className="facet";
      wrap.innerHTML=`<div class="facet-title"><span>${esc(facet.label)}</span><span class="count">${entries.length}</span></div>`;
      const search=document.createElement("input");search.className="facet-search";search.placeholder=`Find ${facet.label.toLowerCase()}…`;wrap.appendChild(search);
      const options=document.createElement("div");options.className="facet-options numeric-options";
      const draw=(term="")=>{
        options.innerHTML="";
        const needle=valueSearchNorm(term);
        let filtered=entries.filter(([key,entry])=>!needle || valueSearchNorm(formatFacetValue(entry.value,facet)).includes(needle) || valueSearchNorm(key).includes(needle));
        filtered.sort((a,b)=>(selected.has(b[0])-selected.has(a[0])) || a[1].value-b[1].value);
        for(const [key,entry] of filtered){
          const lab=document.createElement("label");lab.className="facet-option";
          const cb=document.createElement("input");cb.type="checkbox";cb.checked=selected.has(key);
          cb.onchange=()=>{
            const set=state.numericChoices[facet.key]||new Set();
            cb.checked?set.add(key):set.delete(key);
            state.numericChoices[facet.key]=set;state.page=1;update(false);
          };
          lab.append(cb);
          const tx=document.createElement("span");tx.textContent=formatFacetValue(entry.value,facet);lab.append(tx);
          const co=document.createElement("span");co.className="facet-count";co.textContent=number.format(entry.count);lab.append(co);
          options.append(lab);
        }
      };
      search.oninput=()=>draw(search.value);draw();wrap.appendChild(options);els.facets.appendChild(wrap);
    } else {
      const vals=[];
      for(const p of population){
        for(const v of listValues(getValue(p,facet.key))){
          const n=Number(v);if(Number.isFinite(n)) vals.push(n);
        }
      }
      if(!vals.length) continue;
      const min=Math.min(...vals),max=Math.max(...vals);
      if(min===max && vals.length<3) continue;
      const current=state.numeric[facet.key]||{min:"",max:""};
      const wrap=document.createElement("section");wrap.className="facet";
      wrap.innerHTML=`<div class="facet-title"><span>${esc(facet.label)}</span></div>`;
      const row=document.createElement("div");row.className="range-row";
      const lo=document.createElement("input"),hi=document.createElement("input");
      lo.type=hi.type="number";lo.step=hi.step="any";lo.placeholder="Min";hi.placeholder="Max";lo.value=current.min??"";hi.value=current.max??"";
      const change=()=>{state.numeric[facet.key]={min:lo.value,max:hi.value};state.page=1;clearTimeout(change.t);change.t=setTimeout(()=>update(false),220)};
      lo.oninput=hi.oninput=change;row.append(lo,hi);wrap.append(row);
      const note=document.createElement("div");note.className="range-note";note.textContent=`Available: ${formatFacetValue(min,facet)} — ${formatFacetValue(max,facet)}`;wrap.append(note);
      els.facets.appendChild(wrap);
    }
  }
}
function renderActiveFilters(){
  els.active.innerHTML="";
  const chips=[];
  for(const [key,set] of Object.entries(state.categorical)){
    for(const value of set||[]) chips.push({label:`${facetLabel(key)}: ${value}`,remove:()=>{set.delete(value);state.page=1;update(false)}});
  }
  for(const [key,set] of Object.entries(state.numericChoices)){
    const facet=[...globalFacets,...Object.values(schema).flat()].find(f=>f.key===key);
    for(const value of set||[]) chips.push({label:`${facetLabel(key)}: ${formatFacetValue(Number(value),facet)}`,remove:()=>{set.delete(value);state.page=1;update(false)}});
  }
  for(const [key,r] of Object.entries(state.numeric)){
    if(r?.min||r?.max) chips.push({label:`${facetLabel(key)}: ${r.min||"…"} – ${r.max||"…"}`,remove:()=>{delete state.numeric[key];state.page=1;update(false)}});
  }
  for(const chip of chips){
    const b=document.createElement("button");b.className="filter-chip";b.textContent=chip.label+" ×";b.onclick=chip.remove;els.active.appendChild(b);
  }
}
function visibleColumns(){
  const facets=currentFacetSchema(baseProductsForFacets()).filter(f=>!["manufacturer","mounting_type","package_normalized"].includes(f.key));
  return facets.slice(0,4);
}
function renderTable(filtered){
  const cols=visibleColumns();
  const headers=[
    {key:"compare",label:""},
    {key:"part_number",label:"Manufacturer Part #"},
    {key:"manufacturer",label:"Manufacturer"},
    {key:"description",label:"Description"},
    ...cols,
    {key:"package_normalized",label:"Package / Case"},
    {key:"stock",label:"Stock"},
    {key:"price_amd",label:"Price AMD"}
  ];
  els.table.querySelector("thead").innerHTML="<tr>"+headers.map(h=>`<th>${esc(h.label)}</th>`).join("")+"</tr>";
  const start=(state.page-1)*state.pageSize,end=start+state.pageSize;
  const page=filtered.slice(start,end);
  const tbody=els.table.querySelector("tbody");tbody.innerHTML="";
  for(const p of page){
    const tr=document.createElement("tr");
    const cb=document.createElement("input");cb.type="checkbox";cb.checked=state.compare.has(p.id);cb.title="Add to comparison";
    cb.onchange=()=>{
      if(cb.checked&&state.compare.size>=4){cb.checked=false;alert("You can compare up to four products.");return}
      cb.checked?state.compare.add(p.id):state.compare.delete(p.id);renderCompareState();
    };
    const compareTd=document.createElement("td");compareTd.appendChild(cb);tr.appendChild(compareTd);
    const part=document.createElement("td");part.innerHTML=`<span class="part-number">${highlight(p.part_number)}</span>${p.review_flag?'<span class="review-dot" title="Review recommended"></span>':""}`;tr.appendChild(part);
    const m=document.createElement("td");m.innerHTML=highlight(p.manufacturer);tr.appendChild(m);
    const d=document.createElement("td");d.className="description";d.innerHTML=highlight(p.description||"—");tr.appendChild(d);
    for(const facet of cols){
      const td=document.createElement("td");const v=getValue(p,facet.key);td.textContent=formatFacetValue(v,facet);if(facet.type==="number")td.className="num";tr.appendChild(td);
    }
    const pk=document.createElement("td");pk.textContent=p.package_normalized||p.package||"—";tr.appendChild(pk);
    const st=document.createElement("td");st.className=`num stock ${p.stock>0?"in":"out"}`;st.textContent=number.format(p.stock);tr.appendChild(st);
    const pr=document.createElement("td");pr.className="num";pr.textContent=money.format(p.price_amd);tr.appendChild(pr);
    tbody.appendChild(tr);
  }
  els.empty.hidden=filtered.length>0;els.table.hidden=filtered.length===0;
  els.visible.textContent=filtered.length?`Showing ${number.format(start+1)}–${number.format(Math.min(end,filtered.length))} of ${number.format(filtered.length)}`:"0 products";
}
function renderPagination(total){
  const pages=Math.max(1,Math.ceil(total/state.pageSize));if(state.page>pages)state.page=pages;
  els.pagination.innerHTML="";if(pages<=1)return;
  const add=(label,page,active=false,disabled=false)=>{
    const b=document.createElement("button");b.textContent=label;b.className=active?"active":"";b.disabled=disabled;b.onclick=()=>{state.page=page;render()};els.pagination.appendChild(b);
  };
  add("‹",Math.max(1,state.page-1),false,state.page===1);
  const candidates=new Set([1,pages,state.page-2,state.page-1,state.page,state.page+1,state.page+2]);
  let prev=0;
  for(const p of [...candidates].filter(x=>x>=1&&x<=pages).sort((a,b)=>a-b)){
    if(prev&&p-prev>1){const s=document.createElement("span");s.textContent="…";s.style.padding="6px";els.pagination.appendChild(s)}
    add(String(p),p,p===state.page);prev=p;
  }
  add("›",Math.min(pages,state.page+1),false,state.page===pages);
}
function renderCompareState(){
  els.compareCount.textContent=state.compare.size;els.compare.disabled=state.compare.size<2;
}
function renderCompare(){
  const chosen=products.filter(p=>state.compare.has(p.id));
  if(chosen.length<2)return;
  const keys=new Set(["part_number","manufacturer","description","package_normalized","mounting_type","stock","price_amd","category","family","subcategory"]);
  for(const p of chosen)Object.keys(p.params||{}).forEach(k=>keys.add(k));
  const labels={part_number:"Part number",manufacturer:"Manufacturer",description:"Description",package_normalized:"Package / Case",mounting_type:"Mounting Type",stock:"Stock",price_amd:"Price AMD",category:"Category",family:"Family",subcategory:"Subcategory"};
  const rows=[];
  for(const key of keys){
    const facet=[...globalFacets,...Object.values(schema).flat()].find(f=>f.key===key);
    rows.push(`<tr><td>${esc(labels[key]||facet?.label||key.replaceAll("_"," "))}</td>${chosen.map(p=>{
      const v=getValue(p,key);return `<td>${esc(formatFacetValue(v,facet))}</td>`;
    }).join("")}</tr>`);
  }
  els.compareWrap.innerHTML=`<table class="compare-table"><thead><tr><th>Parameter</th>${chosen.map(p=>`<th>${esc(p.part_number)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
  els.dialog.showModal();
}
function render(){
  const filtered=filterProducts();
  renderBreadcrumbs();renderHeading(filtered.length);renderActiveFilters();renderTable(filtered);renderPagination(filtered.length);renderCompareState();
  els.inStock.checked=state.inStock;els.inStockTop.classList.toggle("active",state.inStock);
  updateURL();
}
function update(rebuildTree=true){
  if(rebuildTree)renderTree();
  renderFacets();render();
}
function exportCSV(){
  const cols=["Part Number","Manufacturer","Description","Category","Family","Subcategory","Package","Mounting","Price AMD","Stock","Parameters"];
  const quote=v=>`"${String(v??"").replaceAll('"','""')}"`;
  const lines=[cols.map(quote).join(";")];
  for(const p of lastFiltered){
    lines.push([p.part_number,p.manufacturer,p.description,p.category,p.family,p.subcategory,p.package_normalized||p.package,p.mounting_type,p.price_amd,p.stock,JSON.stringify(p.params||{})].map(quote).join(";"));
  }
  const blob=new Blob(["\ufeff"+lines.join("\r\n")],{type:"text/csv;charset=utf-8"});
  const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="sgd_filtered_catalog.csv";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function updateURL(){
  const u=new URL(location.href);u.search="";
  if(state.q)u.searchParams.set("q",state.q);
  if(state.category)u.searchParams.set("category",state.category);
  if(state.family)u.searchParams.set("family",state.family);
  if(state.subcategory)u.searchParams.set("subcategory",state.subcategory);
  if(state.inStock)u.searchParams.set("stock","1");
  history.replaceState(null,"",u);
}
function loadURL(){
  const u=new URL(location.href);state.q=u.searchParams.get("q")||"";state.category=u.searchParams.get("category");state.family=u.searchParams.get("family");state.subcategory=u.searchParams.get("subcategory");state.inStock=u.searchParams.get("stock")==="1";els.search.value=state.q;
}
els.search.addEventListener("input",()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{state.q=els.search.value.trim();state.page=1;update(false)},120)});
document.addEventListener("keydown",e=>{if(e.key==="/"&&document.activeElement!==els.search){e.preventDefault();els.search.focus()}});
els.inStock.onchange=()=>{state.inStock=els.inStock.checked;state.page=1;update(false)};
els.inStockTop.onclick=()=>{state.inStock=!state.inStock;state.page=1;update(false)};
els.sort.onchange=()=>{state.sort=els.sort.value;state.page=1;render()};
els.pageSize.onchange=()=>{state.pageSize=Number(els.pageSize.value);state.page=1;render()};
els.clearFilters.onclick=()=>{state.categorical={};state.numeric={};state.numericChoices={};state.inStock=false;state.page=1;update(false)};
els.clearCategory.onclick=()=>{state.category=state.family=state.subcategory=null;state.categorical={};state.numeric={};state.numericChoices={};state.page=1;update()};
els.export.onclick=exportCSV;els.compare.onclick=renderCompare;els.closeCompare.onclick=()=>els.dialog.close();
els.theme.onclick=()=>{const next=document.documentElement.dataset.theme==="dark"?"light":"dark";document.documentElement.dataset.theme=next;localStorage.setItem("sgd-theme",next)};
document.documentElement.dataset.theme=localStorage.getItem("sgd-theme")||"light";
els.footer.textContent=`${number.format(meta.products||products.length)} products · database ${meta.source_database_date||""} · ${meta.auto_classified_pct||""}% auto-classified`;
loadURL();renderTree();renderFacets();render();
})();
