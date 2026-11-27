// Smart search: value-aware query parsing, RU/EN synonyms, fuzzy part-number fallback, analog finder.
// Spliced into the catalog page by tools/apply_smart_search.py; expects `products`, `state`, `getValue`, `esc`, `norm`.

const SS_PREFIX = {p:1e-12, n:1e-9, u:1e-6, m:1e-3, "":1, k:1e3, M:1e6, G:1e9};
const SS_UNITS = [ // longest first; value = canonical unit
  ["ohms","ohm"],["ohm","ohm"],["ом","ohm"],["Ω","ohm"],["r","ohm"],
  ["mhz","Hz"],["khz","Hz"],["ghz","Hz"],["hz","Hz"],["гц","Hz"],
  ["вт","W"],["w","W"],["гн","H"],["h","H"],["ф","F"],["f","F"],["в","V"],["v","V"],["а","A"],["a","A"],
  ["%","%"],["°c","C"],["c","C"],["nm","nm"],["mm","mm"]
];
const SS_UNIT_LABEL = {ohm:"Ω",F:"F",H:"H",V:"V",A:"A",W:"W",Hz:"Hz","%":"%",C:"°C",K:"K",nm:"nm",mm:"mm"};
const SS_KEY_UNIT = [[/_ohm$/,"ohm"],[/_f$/,"F"],[/_h$/,"H"],[/_v$/,"V"],[/_a$/,"A"],[/_w$/,"W"],[/_hz$/,"Hz"],
  [/^tolerance_pct/,"%"],[/^temperature_c_/,"C"],[/_nm$/,"nm"],[/_mm$/,"mm"],[/_k$/,"K"]];
const SS_SYNONYMS = {
  "резистор":["resistor","res "],"резисторы":["resistor","res "],"конденсатор":["capacitor","cap"],"конденсаторы":["capacitor","cap"],
  "керамический":["ceramic","cer"],"электролит":["electrolytic","alu"],"танталовый":["tantalum"],"пленочный":["film"],"плёночный":["film"],
  "термистор":["thermistor","ntc","ptc"],"термисторы":["thermistor","ntc","ptc"],"терморезистор":["thermistor","ntc"],
  "индуктивность":["inductor","coil","choke"],"дроссель":["choke","inductor"],"катушка":["coil","inductor"],
  "диод":["diod"],"диоды":["diod"],"стабилитрон":["zener"],"шоттки":["schottky"],"светодиод":["led"],"светодиоды":["led"],
  "транзистор":["transistor"],"мосфет":["mosfet","n-ch","p-ch"],"полевой":["mosfet","-ch"],"биполярный":["npn","pnp"],
  "микросхема":["ic"],"микроконтроллер":["mcu","microcontroller"],"контроллер":["controller"],"стабилизатор":["regulator","ldo"],
  "усилитель":["amplifier","amp"],"операционный":["op amp","opamp","operational"],"компаратор":["comparator"],"драйвер":["driver"],
  "память":["memory","eeprom","flash"],"разъем":["connector","con "],"разъём":["connector","con "],"разъемы":["connector","con "],
  "реле":["relay"],"кнопка":["switch","button","tact"],"переключатель":["switch"],"предохранитель":["fuse"],"варистор":["varistor"],
  "кварц":["crystal","xtal","quartz","qrz"],"резонатор":["resonator","crystal"],"генератор":["oscillator"],"датчик":["sensor"],"сенсор":["sensor"],
  "оптопара":["optocoupler","opto"],"трансформатор":["transformer"],"дисплей":["display","lcd","oled"],"индикатор":["display","indicator"],
  "батарея":["battery"],"аккумулятор":["battery"],"кабель":["cable"],"провод":["wire","cable"],"модуль":["modul"],"антенна":["antenna"],
  "радиатор":["heatsink","heat sink"],"вентилятор":["fan"],"зуммер":["buzzer"],"динамик":["speaker"],"микрофон":["microphone"],
  "smd":["smd","surface mount"],"выводной":["through hole","radial","axial","dip"],"температуры":["temperature"]
};

function ssNum(s){ return Number(String(s).replace(",", ".")); }
function ssUnitSplit(rest){
  // rest: letters after the number, e.g. "kOhm", "мкФ", "uF", "MHz", "%". Returns {mult, unit, ok}.
  let r = rest.replace(/[µμ]/g, "u").replace(/мк/gi, "u");
  const low = r.toLowerCase();
  for (const [suf, unit] of SS_UNITS){
    if (low.endsWith(suf)){
      let pre = r.slice(0, r.length - suf.length);
      if (unit === "Hz" && suf.length === 3) pre = suf[0] === "m" ? "M" : suf[0];   // MHz/kHz/GHz
      if (unit === "ohm" && suf === "r" && pre) continue;                            // "kr" etc. not a unit
      const p = ssPrefix(pre);
      if (p === null) continue;
      return {mult: p, unit};
    }
  }
  const p = ssPrefix(r);
  return p === null ? null : {mult: p, unit: null, prefixed: r !== ""};
}
function ssPrefix(pre){
  if (pre === "") return 1;
  const map = {p:"p",n:"n",u:"u",m:"m",k:"k",K:"k",M:"M",G:"G","п":"p","н":"n","м":"m","к":"k","К":"k","М":"M","Г":"G"};
  return pre.length === 1 && map[pre] ? SS_PREFIX[map[pre]] : null;
}

// Parse one query token into a value condition, or null when it is plain text.
function ssParseValueToken(tok){
  let t = tok.replace(/≥/g, ">=").replace(/≤/g, "<=");
  let op = "=";
  const m0 = t.match(/^(>=|<=|>|<)(.+)$/);
  if (m0){ op = m0[1]; t = m0[2]; }
  const rng = t.match(/^([+-]?\d+(?:[.,]\d+)?[^\d\-~.]*)(?:-|~|\.\.)([+-]?\d+(?:[.,]\d+)?[^\d]*)$/);
  if (rng && op === "="){
    let a = ssParseValueToken(rng[1]), b = ssParseValueToken(rng[2]);
    // "10-50V": a bare side borrows the other side's unit (multiplier stays 1).
    if (!a && b && /^[+-]?\d+(?:[.,]\d+)?$/.test(rng[1])) a = {v: ssNum(rng[1]), unit: b.unit};
    if (a && !b && /^[+-]?\d+(?:[.,]\d+)?$/.test(rng[2])) b = {v: ssNum(rng[2]), unit: a.unit};
    if (a && b && (a.unit || b.unit) && (!a.unit || !b.unit || a.unit === b.unit)){
      return {op: "range", v: Math.min(a.v, b.v), v2: Math.max(a.v, b.v), unit: a.unit || b.unit, text: tok};
    }
    return null;
  }
  const emb = t.match(/^(\d+)([RrKkMm]|[pnuкмКМ])(\d+)$/);       // 4K7, 4R7, 1M5, 4n7
  if (emb){
    const L = emb[2];
    const v = ssNum(`${emb[1]}.${emb[3]}`);
    if (/[Rr]/.test(L)) return {op, v, unit: "ohm", text: tok};
    if (/[KkкК]/.test(L)) return {op, v: v * 1e3, unit: "ohm", text: tok};
    if (L === "M" || L === "М") return {op, v: v * 1e6, unit: "ohm", text: tok};
    if (L === "m" || L === "м") return null;
    return {op, v: v * SS_PREFIX[{p:"p",n:"n",u:"u"}[L]], unit: null, text: tok};
  }
  const bval = t.match(/^[Bb](\d{4})$/);                           // B3435 -> B-value
  if (bval) return {op, v: Number(bval[1]), unit: "K", text: tok};
  const m = t.match(/^([+-]?\d+(?:[.,]\d+)?)([^\d\s]+)$/);
  if (!m) return null;                                             // bare numbers stay text (0603, 3435)
  const v = ssNum(m[1]);
  if (/^[Kk]$/.test(m[2]) && Math.abs(v) >= 1000) return {op, v, unit: "K", text: tok};   // 3435K = kelvin
  const u = ssUnitSplit(m[2]);
  if (!u || (!u.unit && !u.prefixed)) return null;
  return {op, v: v * u.mult, unit: u.unit, text: tok};
}

// Quantities written in free text (descriptions, descriptive part numbers).
function ssScanText(text){
  const out = [];
  if (!text) return out;
  const s = String(text);
  const emb = /(^|[^A-Za-z0-9.])(\d+)([RKM])(\d+)(?![A-Za-z0-9])/g;
  let m;
  while ((m = emb.exec(s))){
    const v = ssNum(`${m[2]}.${m[4]}`) * (m[3] === "R" ? 1 : m[3] === "K" ? 1e3 : 1e6);
    out.push({v, u: "ohm"});
  }
  const re = /([+-]?)(\d+(?:\.\d+)?)([A-Za-zΩµμ%°]*)/g;
  while ((m = re.exec(s))){
    const start = m.index, prev = start > 0 ? s[start - 1] : "";
    const next = s[start + m[0].length] || "";
    if (/[A-Za-z0-9.]/.test(prev) && !m[1]) continue;              // inside a word: 2N7002, X7R
    if (/[0-9]/.test(next)) continue;                              // 4K7 handled above; 2N7002
    let sign = m[1];
    if (sign && /[A-Za-z0-9]/.test(prev)) sign = "";                // "-40C-125C": second '-' is a separator
    const v = ssNum(sign + m[2]);
    const suf = m[3].replace(/°C/i, "C");
    if (!suf) continue;
    if (/^K$/.test(suf) && Math.abs(v) >= 1000){ out.push({v, u: "K"}); continue; }
    const u = ssUnitSplit(suf);
    if (!u || (!u.unit && !u.prefixed)) continue;
    out.push({v: v * u.mult, u: u.unit});
  }
  return out;
}

const SS_DESCRIPTIVE_PN = new Set(["Passive Components", "Circuit Protection"]);
function ssPrepare(p){
  if (p._ss) return p._ss;
  const qty = [];
  for (const [k, val] of Object.entries(p.params || {})){
    const rule = SS_KEY_UNIT.find(([re]) => re.test(k));
    if (!rule) continue;
    for (const x of (Array.isArray(val) ? val : [val])) if (Number.isFinite(Number(x))) qty.push({v: Number(x), u: rule[1]});
  }
  qty.push(...ssScanText(p.description));
  if (SS_DESCRIPTIVE_PN.has(p.category)) qty.push(...ssScanText(p.part_number));
  const text = [p.part_number, p.manufacturer, p.description, p.package, p.package_normalized, p.category, p.family, p.subcategory, p.type_detail, p.mounting_type]
    .filter(Boolean).join(" \u0001 ").toLowerCase();
  p._ss = {qty, text, pn: norm(p.part_number), mn: norm(p.manufacturer), dn: norm(p.description)};
  return p._ss;
}

function ssValueEq(a, b){ return Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 0.005 + 1e-15; }
function ssValueMatch(cond, qty){
  for (const x of qty){
    if (cond.unit && x.u && cond.unit !== x.u) continue;
    if (cond.unit && !x.u && !["ohm", "F", "H"].includes(cond.unit)) continue;
    if (!cond.unit && x.u && ["%", "C", "K"].includes(x.u)) continue;
    const v = x.v;
    if (cond.op === "=" && ssValueEq(v, cond.v)) return true;
    if (cond.op === ">=" && (v >= cond.v || ssValueEq(v, cond.v))) return true;
    if (cond.op === "<=" && (v <= cond.v || ssValueEq(v, cond.v))) return true;
    if (cond.op === ">" && v > cond.v && !ssValueEq(v, cond.v)) return true;
    if (cond.op === "<" && v < cond.v && !ssValueEq(v, cond.v)) return true;
    if (cond.op === "range" && v >= cond.v * 0.9999 && v <= cond.v2 * 1.0001) return true;
  }
  return false;
}

let ssCache = {q: null, parsed: null};
function ssParseQuery(q){
  if (ssCache.q === q) return ssCache.parsed;
  const raw = q.trim();
  const tokens = raw.split(/\s+/).filter(Boolean);
  const values = [], texts = [];
  for (const tok of tokens){
    const cleaned = tok.replace(/^[,;]+|[,;]+$/g, "");
    if (!cleaned) continue;
    const val = ssParseValueToken(cleaned);
    if (val){ values.push(val); continue; }
    const low = cleaned.toLowerCase();
    const syn = SS_SYNONYMS[low] || SS_SYNONYMS[low.replace(/ы$|и$|ов$/, "")];
    texts.push({text: cleaned, alts: syn ? [low, ...syn] : [low], nalt: norm(cleaned), syn: Boolean(syn)});
  }
  const parsed = {raw, rawNorm: norm(raw), values, texts};
  ssCache = {q, parsed, scores: new Map()};
  return parsed;
}

function ssFormatValue(c){
  const u = c.unit ? (SS_UNIT_LABEL[c.unit] || c.unit) : "";
  const plain = ["%", "C", "K"].includes(c.unit);
  const f = v => plain ? `${Number(v.toPrecision(6))}${c.unit === "K" ? " " : ""}${u}` : formatSI(v, u).replace(/ (?=[pnµmkMG]?$)/, "");
  if (c.op === "range") return `${f(c.v)} … ${f(c.v2)}`;
  return `${c.op === "=" ? "" : c.op + " "}${f(c.v)}`;
}
function ssDescribe(parsed){
  const parts = parsed.values.map(ssFormatValue);
  for (const t of parsed.texts) parts.push(t.syn ? `${t.text} → ${t.alts.slice(1).map(a => a.trim()).join(" / ")}` : `“${t.text}”`);
  return parts.join(" · ");
}

function ssScore(p, parsed){
  const s = ssPrepare(p);
  let score = 0;
  if (parsed.rawNorm){
    if (s.pn === parsed.rawNorm) score += 1000;
    else if (s.pn.startsWith(parsed.rawNorm)) score += 600;
    else if (parsed.rawNorm.length >= 3 && s.pn.includes(parsed.rawNorm)) score += 420;
  }
  for (const t of parsed.texts){
    let hit = 0;
    if (t.syn){                       // translated word: whole-text match only, no separator-stripped part-number match
      for (const a of t.alts) if (s.text.includes(a)) hit = Math.max(hit, 12);
    } else if (/^\d{4}$/.test(t.text)){  // imperial size code: part number, raw package or the code before "(… metric)"
      if (s.pn.includes(t.text)) hit = 40;
      else if (String(p.package || "").includes(t.text) || String(p.package_normalized || "").startsWith(t.text)) hit = 25;
    } else {
      const a = t.alts[0];
      if (t.nalt && s.pn.includes(t.nalt)) hit = 40;
      else if (s.mn && s.mn === t.nalt) hit = 30;
      else if (s.text.includes(a)) hit = 12;
    }
    if (!hit && t.nalt.length >= 3 && (s.pn.includes(t.nalt) || s.dn.includes(t.nalt))) hit = 10;
    if (!hit) return -1;
    score += hit;
  }
  for (const c of parsed.values){
    if (!ssValueMatch(c, s.qty)){
      // A value token may also be literal text in the part number (e.g. "10uF" inside a code),
      // but only as a whole number: "10k" must not hit "910K" or "10K2".
      if (!c.text) return -1;
      if (!c.re) c.re = new RegExp(`(^|[^0-9.])${c.text.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^0-9])`);
      if (!c.re.test(String(p.part_number).toLowerCase())) return -1;
      score += 15;
    } else score += 30;
  }
  return score;
}

// Fuzzy fallback: part numbers within a small edit distance of the (single) query token.
function ssEditDistanceWithin(a, b, max){
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++){
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++){
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return false;
    prev = cur;
  }
  return prev[b.length] <= max;
}
function ssFuzzyScore(p, parsed){
  const q = parsed.rawNorm;
  if (q.length < 4) return -1;
  const pn = ssPrepare(p).pn, max = q.length >= 8 ? 2 : 1;
  for (const L of [q.length - 1, q.length, q.length + 1]){
    if (L <= 0 || L > pn.length) continue;
    // compare against the part-number prefix and every window of similar length
    for (let i = 0; i + L <= pn.length; i++){
      if (ssEditDistanceWithin(q, pn.slice(i, i + L), max)) return i === 0 ? 50 : 20;
    }
  }
  return -1;
}

// Analog finder.
const SS_EQUAL_KEYS = ["primary_resistance_ohm","primary_capacitance_f","primary_inductance_h","primary_frequency_hz",
  "output_voltage_min_v","output_voltage_max_v","wavelength_nm","dielectric","fuse_speed","polarity","topology","contact_count","row_count","pitch_mm"];
const SS_MIN_KEYS = ["rated_voltage_v","rated_current_a","rated_power_w","output_current_max_a","isolation_voltage_v"];
function ssAnalogCriteria(src){
  const s = ssPrepare(src), crit = [], notes = [];
  const pv = k => getValue(src, k);
  crit.push({label: `subcategory: ${src.subcategory}`, test: p => p.subcategory === src.subcategory});
  const passive = SS_DESCRIPTIVE_PN.has(src.category);
  for (const k of SS_EQUAL_KEYS){
    const v = pv(k);
    if (v == null || v === "") continue;
    if (!passive && k === "primary_capacitance_f") continue;          // e.g. MOSFET Ciss: not a selection criterion
    if (!passive && k === "primary_resistance_ohm"){                    // e.g. Rds(on): lower is as good or better
      crit.push({label: `${facetLabel(k)} ≤ ${formatFacetValue(v, ssFacet(k))}`,
        test: p => { const x = Number(getValue(p, k)); return Number.isFinite(x) && x <= Number(v) * 1.0001; }});
      continue;
    }
    const want = listValues(v).map(String).sort().join("|");
    crit.push({label: `${facetLabel(k)} = ${formatFacetValue(v, ssFacet(k))}`,
      test: p => { const x = getValue(p, k); return x != null && (typeof v === "number" ? ssValueEq(Number(x), v) : listValues(x).map(String).sort().join("|") === want); }});
  }
  if (pv("primary_resistance_ohm") == null){   // e.g. NTC "10K" written only in the description
    const r = s.qty.find(x => x.u === "ohm" || (x.u === null && src.family && /thermistor|resistor|sensor/i.test(`${src.family} ${src.subcategory} ${src.description}`)));
    if (r) crit.push({label: `R = ${formatSI(r.v, "Ω")}`, test: p => ssPrepare(p).qty.some(x => (x.u === "ohm" || x.u === null) && ssValueEq(x.v, r.v))});
  }
  const b = s.qty.find(x => x.u === "K");
  if (b) crit.push({label: `B = ${b.v} K`, test: p => ssPrepare(p).qty.some(x => x.u === "K" && Math.abs(x.v - b.v) <= b.v * 0.01)});
  else if (/thermistor|ntc/i.test(`${src.subcategory} ${src.description}`)) notes.push("B-value is not in the source data, so check the R/T curve in the datasheet");
  for (const k of SS_MIN_KEYS){
    const v = Number(pv(k));
    if (!Number.isFinite(v)) continue;
    crit.push({label: `${facetLabel(k)} ≥ ${formatFacetValue(v, ssFacet(k))}`, test: p => { const x = Number(getValue(p, k)); return !Number.isFinite(x) || x >= v * 0.9999; }});
  }
  const tol = Number(pv("tolerance_pct_min"));
  if (Number.isFinite(tol)) crit.push({label: `tolerance ≤ ${tol}%`, test: p => { const x = Number(getValue(p, "tolerance_pct_min")); return Number.isFinite(x) && x <= tol + 1e-9; }});
  const tmin = Number(pv("temperature_c_min")), tmax = Number(pv("temperature_c_max"));
  if (Number.isFinite(tmin) && Number.isFinite(tmax) && tmin < tmax)
    crit.push({label: `temperature ⊇ ${tmin}…${tmax} °C`, test: p => { const a = Number(getValue(p, "temperature_c_min")), z = Number(getValue(p, "temperature_c_max")); return !(Number.isFinite(a) && Number.isFinite(z)) || (a <= tmin && z >= tmax); }});
  if (src.mounting_type === "Surface Mount" && src.package_normalized)
    crit.push({label: `package = ${src.package_normalized}`, test: p => p.package_normalized === src.package_normalized});
  return {crit, notes};
}
function ssFacet(k){ return [...globalFacets, ...Object.values(schema).flat()].find(f => f.key === k); }

// ---- page hooks (replace the original searchScore/baseMatch) ----
let ssAnalog = null, ssPrevScope = null;
function ssAnalogState(){
  if (state.analogOf == null) return null;
  if (!ssAnalog || ssAnalog.id !== state.analogOf){
    const src = productsById.get(String(state.analogOf));
    ssAnalog = src ? {id: state.analogOf, src, ...ssAnalogCriteria(src)} : null;
  }
  return ssAnalog;
}
function searchScore(p){
  const a = ssAnalogState();
  if (a) return p.id === a.id ? 1000 : (a.crit.every(c => c.test(p)) ? 100 : -1);
  const q = state.q.trim();
  if (!q) return 0;
  const parsed = ssParseQuery(q), key = (state.fuzzy ? "f" : "e") + p.id;
  if (ssCache.scores.has(key)) return ssCache.scores.get(key);
  let s = ssScore(p, parsed);
  if (s < 0 && state.fuzzy) s = ssFuzzyScore(p, parsed);
  ssCache.scores.set(key, s);
  return s;
}
function baseMatch(p){
  if (!categoryMatch(p)) return false;
  if (state.inStock && !(p.stock > 0)) return false;
  if ((state.q || state.analogOf != null) && searchScore(p) < 0) return false;
  return true;
}
function ssDecideFuzzy(){
  state.fuzzy = false;
  if (state.q && state.analogOf == null && !products.some(baseMatch)) state.fuzzy = true;
}
function ssStartAnalog(p){
  if (state.analogOf == null) ssPrevScope = {category: state.category, family: state.family, subcategory: state.subcategory};
  state.analogOf = p.id; state.q = ""; els.search.value = ""; state.fuzzy = false;
  state.category = p.category; state.family = p.family; state.subcategory = p.subcategory;
  state.categorical = {}; state.numeric = {}; state.numericChoices = {}; state.page = 1; update();
}
function ssLeaveAnalog(){
  if (state.analogOf == null) return false;
  state.analogOf = null; ssAnalog = null;
  const prev = ssPrevScope || {category: null, family: null, subcategory: null};
  state.category = prev.category; state.family = prev.family; state.subcategory = prev.subcategory; ssPrevScope = null;
  return true;
}
function ssStopAnalog(){ ssLeaveAnalog(); state.page = 1; update(); }
function ssOnQueryInput(){
  const left = ssLeaveAnalog();
  state.q = els.search.value.trim(); ssDecideFuzzy(); state.page = 1; update(left);
}
