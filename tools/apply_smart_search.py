#!/usr/bin/env python3
"""Splice src/smart-search.js and its UI hooks into the catalog page.

First run: replaces the original plain-substring search (searchScore/baseMatch/highlight) and adds hooks.
Later runs: only refreshes the code between the smart-search markers. Every replacement is asserted to
match exactly once, so a changed page fails loudly instead of being patched in the wrong place.
Usage: python tools/apply_smart_search.py catalog-....html
"""
import re, sys
from pathlib import Path

page_path = Path(sys.argv[1])
root = Path(__file__).resolve().parent.parent
lib = (root / "src" / "smart-search.js").read_text(encoding="utf-8")
html = page_path.read_bytes().decode("utf-8")
CRLF = "\r\n" in html                       # the page is stored with CRLF; match on LF, write back as found
html = html.replace("\r\n", "\n")
BEGIN, END = "/* smart-search:begin */", "/* smart-search:end */"

def sub_once(old, new):
    global html
    n = html.count(old)
    if n != 1:
        raise SystemExit(f"expected exactly one match, found {n}: {old[:80]!r}")
    html = html.replace(old, new)

if BEGIN in html:
    html = re.sub(re.escape(BEGIN) + r".*?" + re.escape(END), lambda m: BEGIN + "\n" + lib + "\n" + END, html, count=1, flags=re.S)
    page_path.write_bytes((html.replace("\n", "\r\n") if CRLF else html).encode("utf-8"))
    print("smart search library refreshed")
    sys.exit(0)

OLD_SEARCH = '''function searchScore(p){
  const q=state.q.trim();
  if(!q) return 0;
  const qn=norm(q), pn=norm(p.part_number), mn=norm(p.manufacturer), dn=norm(p.description);
  if(pn===qn) return 1000;
  if(pn.startsWith(qn)) return 600;
  if(pn.includes(qn)) return 420;
  if(mn===qn) return 250;
  if(mn.includes(qn)) return 180;
  if(dn.includes(qn)) return 100;
  const tokens=q.toLowerCase().split(/\\s+/).filter(Boolean);
  if(tokens.length && tokens.every(t=>(`${p.part_number} ${p.manufacturer} ${p.description} ${p.package}`).toLowerCase().includes(t))) return 60;
  return -1;
}
function baseMatch(p){
  if(!categoryMatch(p)) return false;
  if(state.inStock && !(p.stock>0)) return false;
  if(state.q && searchScore(p)<0) return false;
  return true;
}'''
NEW_SEARCH = BEGIN + "\n" + lib + "\n" + END   # hooks live in the library
sub_once(OLD_SEARCH, NEW_SEARCH)

sub_once('''  q:"", category:null, family:null, subcategory:null, inStock:false,''',
         '''  q:"", category:null, family:null, subcategory:null, inStock:false, analogOf:null, fuzzy:false,''')

OLD_HL = '''  const parts=q.split(/\\s+/).filter(Boolean).map(x=>x.replace(/[.*+?^${}()|[\\]\\\\]/g,"\\\\$&"));'''
NEW_HL = '''  const parsed=ssParseQuery(q);
  const words=[...parsed.texts.flatMap(t=>t.syn?t.alts.slice(1).map(a=>a.trim()):[t.text]),...parsed.values.map(v=>v.text)].filter(w=>w.length>1);
  const parts=words.map(x=>x.replace(/[.*+?^${}()|[\\]\\\\]/g,"\\\\$&"));'''
sub_once(OLD_HL, NEW_HL)

OLD_HEAD = '''  const label=state.subcategory||state.family||state.category||"All electronic components";
  els.title.textContent=label;
  const context=[];
  if(state.q) context.push(`matching “${state.q}”`);
  if(state.inStock) context.push("in stock");
  els.summary.textContent=`${number.format(count)} products${context.length?" "+context.join(", "):""}`;'''
NEW_HEAD = '''  const a=ssAnalogState();
  const label=a?`Analogs of ${a.src.part_number}`:(state.subcategory||state.family||state.category||"All electronic components");
  els.title.textContent=label;
  const context=[];
  if(state.q) context.push(`matching “${state.q}”`);
  if(state.inStock) context.push("in stock");
  els.summary.textContent=`${number.format(count)} products${context.length?" "+context.join(", "):""}`;
  const info=document.getElementById("queryUnderstood");
  if(info){
    let html="";
    if(a) html=`Criteria: ${a.crit.map(c=>esc(c.label)).join(" · ")}${a.notes.length?`<br><em>${a.notes.map(esc).join("; ")}</em>`:""}`;
    else if(state.q){
      const d=ssDescribe(ssParseQuery(state.q));
      html=`Search understood as: ${esc(d)}${state.fuzzy?" · <em>no exact match, so showing similar part numbers</em>":""}`;
    }
    info.innerHTML=html;info.hidden=!html;
  }'''
sub_once(OLD_HEAD, NEW_HEAD)

sub_once('''<p id="resultSummary"></p>''', '''<p id="resultSummary"></p>
        <p id="queryUnderstood" class="query-understood" hidden></p>''')

OLD_PART = '''    const part=document.createElement("td");part.innerHTML=`<span class="part-number">${highlight(p.part_number)}</span>${p.review_flag?'<span class="review-dot" title="Review recommended"></span>':""}`;tr.appendChild(part);'''
NEW_PART = '''    const part=document.createElement("td");part.innerHTML=`<span class="part-number">${highlight(p.part_number)}</span>${p.review_flag?'<span class="review-dot" title="Review recommended"></span>':""}<button type="button" class="analog-button" title="Find analogs (same subcategory, matching key values)" aria-label="Find analogs of ${esc(p.part_number)}">≈</button>`;part.querySelector(".analog-button").onclick=()=>ssStartAnalog(p);tr.appendChild(part);'''
sub_once(OLD_PART, NEW_PART)

OLD_CHIPS = '''  for(const chip of chips){
    const b=document.createElement("button");b.className="filter-chip";'''
NEW_CHIPS = '''  if(state.analogOf!=null){const a=ssAnalogState();chips.unshift({label:`Analogs of ${a?a.src.part_number:state.analogOf}`,remove:ssStopAnalog})}
  for(const chip of chips){
    const b=document.createElement("button");b.className="filter-chip";'''
sub_once(OLD_CHIPS, NEW_CHIPS)

sub_once('''  if(state.inStock)u.searchParams.set("stock","1");''',
         '''  if(state.inStock)u.searchParams.set("stock","1");
  if(state.analogOf!=null)u.searchParams.set("analog",String(state.analogOf));''')
sub_once('''state.inStock=u.searchParams.get("stock")==="1";els.search.value=state.q;''',
         '''state.inStock=u.searchParams.get("stock")==="1";els.search.value=state.q;const an=u.searchParams.get("analog");state.analogOf=an&&productsById.has(an)?productsById.get(an).id:null;ssDecideFuzzy();''')
sub_once('''state.q=els.search.value.trim();state.page=1;update(false)},120)''',
         '''ssOnQueryInput()},120)''')

sub_once('''placeholder="Search part number, manufacturer, description…"''',
         '''placeholder="Part #, value or words, e.g. 10k 1% 0603 · 100nF 50V · >=2A · термистор 10k"''')
sub_once('''<span>Remove a filter or try a broader part number.</span>''',
         '''<span>Remove a filter, use fewer words, or try a value such as 10k, 100nF or >=50V.</span>''')

CSS = '''.query-understood{margin:4px 0 0;font-size:12px;color:var(--muted)}
.query-understood em{color:var(--accent-dark);font-style:normal}
.analog-button{margin-left:6px;border:1px solid var(--line);background:var(--panel2);color:var(--blue);border-radius:5px;padding:0 6px;font-size:13px;line-height:18px;vertical-align:middle}
.analog-button:hover{border-color:var(--blue)}
</style>'''
n = html.count("</style>")
if n < 1:
    raise SystemExit("no </style> found")
html = html.replace("</style>", CSS, 1)

page_path.write_bytes((html.replace("\n", "\r\n") if CRLF else html).encode("utf-8"))
print("smart search applied")
