#!/usr/bin/env python3
"""Refresh the catalog page in place with the current sgd.am stock list.

Pipeline (see docs/REFRESH.md):
  1. Decode the catalog currently embedded in the page (it is the classification base).
  2. Plan search terms (>= 4 chars, the site's minimum) whose matches cover every known item.
  3. Run each search on sgd.am, parse the result tables.
  4. Merge: known items keep id/classification/params; new items are classified by nearest neighbour.
  5. Re-embed data into the same page file.

Usage: python tools/refresh_catalog.py PAGE.html [--min-ratio 0.8] [--dry-run]
Exits non-zero (and leaves PAGE untouched) when a sanity check fails.
"""
import argparse, base64, copy, datetime, gzip, html as htmlmod, json, random, re, sys, time
import urllib.parse, urllib.request
from collections import Counter, defaultdict
from pathlib import Path

SOURCE = "https://sgd.am/"
FULL_LIST_QUERY = "%%%%"
CLASS = ("category", "family", "subcategory", "type_detail")
REVIEW_BELOW = 0.75

# ---------- 1. page <-> data ----------

def read_page(path):
    page = path.read_bytes().decode("utf-8")
    m = re.search(r"window\.SGD_META\s*=", page)
    meta, _ = json.JSONDecoder().raw_decode(page, m.end())
    b64 = re.search(r'window\.SGD_CATALOG_GZIP_B64\s*=\s*"([^"]+)"', page).group(1)
    inner = gzip.decompress(base64.b64decode(b64)).decode("utf-8")
    m2 = re.match(r"\s*window\.SGD_CATALOG\s*=", inner)
    catalog, _ = json.JSONDecoder().raw_decode(inner, m2.end())
    return page, meta, catalog

def write_page(path, page, meta, catalog):
    m = re.search(r"window\.SGD_META\s*=", page)
    _, end = json.JSONDecoder().raw_decode(page, m.end())
    page = page[:m.end()] + json.dumps(meta, ensure_ascii=False, separators=(",", ":")) + page[end:]
    inner = "window.SGD_CATALOG=" + json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + ";"
    b64 = base64.b64encode(gzip.compress(inner.encode("utf-8"), compresslevel=9, mtime=0)).decode("ascii")
    page, n = re.subn(r'(window\.SGD_CATALOG_GZIP_B64\s*=\s*")[^"]+(")', lambda mm: mm.group(1) + b64 + mm.group(2), page)
    assert n == 1
    path.write_bytes(page.encode("utf-8"))

# ---------- 2. query planning ----------

def plan_queries(catalog):
    """Greedy set cover over 4-grams/tokens of part number + description.
    Assumes the site search is a case-insensitive substring match on name or description."""
    texts = [((p["part_number"] or "") + "\n" + (p["description"] or "")).lower() for p in catalog]
    gram = defaultdict(set)
    cand = set()
    for i, t in enumerate(texts):
        for j in range(len(t) - 3):
            g = t[j:j + 4]
            if "\n" not in g:
                gram[g].add(i)
                cand.add(g)
        for tok in re.split(r"[\s,;/_()\[\]]+", t):
            if len(tok) > 4:
                cand.add(tok)
    # The site may trim the query; '?' (seen in mangled descriptions) returns no result table, and
    # '%'/'_' could act as SQL LIKE wildcards. Keep plain terms only.
    cand = sorted(c for c in cand if c == c.strip() and re.fullmatch(r"[a-z0-9 ,.\-+/=:()]+", c) and re.search(r"[a-z0-9]", c))
    cover = {c: gram[c] if len(c) == 4 else {i for i in gram.get(c[:4], ()) if c in texts[i]} for c in cand}
    left, chosen = set(range(len(texts))), []
    while left:
        best = max(cand, key=lambda c: len(cover[c] & left))  # sorted input => deterministic ties
        if not cover[best] & left:
            break
        chosen.append(best)
        left -= cover[best]
    if left:
        raise SystemExit(f"cannot cover {len(left)} items with >=4-char terms")
    return chosen

# ---------- 3. fetch ----------

ROW = re.compile(r"<tr>\s*" + r"\s*".join([r"<td>(.*?)</td>"] * 6) + r"\s*</tr>", re.S)
COUNT = re.compile(r"Search results:\s*(\d+)\s*records found")
DATE = re.compile(r"Database updated on ([^<]+)<")

def fetch_all(queries, delay, timeout=120):
    rows, db_date = {}, None
    for n, q in enumerate(queries, 1):
        body = urllib.parse.urlencode({"query": q, "search_frm": "⌕"}).encode()
        req = urllib.request.Request(SOURCE, data=body, headers={"User-Agent": "sgd-catalog-refresh/1.0"})
        # sgd.am stops answering for a while after a burst of searches (seen from GitHub runners):
        # back off 30 s, 60 s, 120 s, 240 s before giving up.
        # A reply without a complete result table (error page, throttling, cut-off body) is retried too.
        for attempt in range(5):
            problem = None
            try:
                with urllib.request.urlopen(req, timeout=timeout) as r:
                    status, raw = r.status, r.read()
                t = raw.decode("utf-8", errors="replace")
                found = [tuple(htmlmod.unescape(c).strip() for c in m.groups()) for m in ROW.finditer(t)]
                m = COUNT.search(t)
                if not m or int(m.group(1)) != len(found):
                    snippet = re.sub(r"\s+", " ", re.sub(r"(?s)<style.*?</style>|<[^>]+>", " ", t))[:200]
                    problem = (f"site reports {m.group(1) if m else '?'} rows, parsed {len(found)} "
                               f"(HTTP {status}, {len(raw)} bytes, text: {snippet!r})")
            except OSError as e:
                problem = str(e)
            if not problem:
                break
            if attempt == 4:
                raise SystemExit(f"query {q!r}: {problem}")
            wait = 30 * 2 ** attempt
            print(f"  search {n} ({q!r}) failed: {problem}; retrying in {wait} s", flush=True)
            time.sleep(wait)
        if DATE.search(t):
            db_date = db_date or DATE.search(t).group(1).strip()
        # The source can list identical rows; keep the largest multiplicity seen in one result set.
        for r in set(found):
            rows[r] = max(rows.get(r, 0), found.count(r))
        if n % 25 == 0:
            print(f"  {n}/{len(queries)} searches, {len(rows)} distinct rows", flush=True)
        time.sleep(delay)
    keys = ["name", "producer", "package", "price", "stock", "description"]
    return db_date, [dict(zip(keys, r)) for r, k in rows.items() for _ in range(k)]

# ---------- 4. merge ----------

def num(x):
    v = float(str(x).replace(",", "").strip())
    return int(v) if v.is_integer() else v

def desc_prefixes(d):
    seg = [s.strip().lower() for s in (d or "").split(",")]
    return [", ".join(seg[:n]) for n in range(len(seg), 0, -1)]

def pn_prefix(pn):
    return re.split(r"[\s/_]", (pn or "").strip().upper(), maxsplit=1)[0]

class Classifier:
    """Nearest neighbour on the existing catalog: same part number > same description >
    longest shared comma-prefix of the description > part-number prefix."""
    def __init__(self, items):
        self.by_pn, self.by_desc, self.by_pref, self.by_pnp = (defaultdict(list) for _ in range(4))
        self.by_pkg = defaultdict(Counter)
        for p in items:
            c = tuple(p[k] for k in CLASS)
            self.by_pn[p["part_number"]].append(p)
            if (p["description"] or "").strip():   # an empty description says nothing about the part
                self.by_desc[p["description"].strip().lower()].append(c)
            for pref in desc_prefixes(p["description"])[1:]:
                self.by_pref[pref].append(c)
            self.by_pnp[pn_prefix(p["part_number"])].append(c)
            self.by_pkg[p["package"]][(p["package_normalized"], p["mounting_type"])] += 1

    @staticmethod
    def vote(classes):
        (c, n), = Counter(classes).most_common(1)
        return c, n / len(classes)

    def classify(self, pn, desc):
        if self.by_pn.get(pn):
            src = self.by_pn[pn][0]
            return tuple(src[k] for k in CLASS), 0.95, "carried_same_part_number", src
        d = (desc or "").strip().lower()
        if self.by_desc.get(d):
            c, share = self.vote(self.by_desc[d])
            return c, round(0.9 * share, 2), "nn_description_exact", None
        for pref in desc_prefixes(desc)[1:]:
            if self.by_pref.get(pref):
                c, share = self.vote(self.by_pref[pref])
                return c, round(0.8 * share, 2), "nn_description_prefix", None
        if self.by_pnp.get(pn_prefix(pn)):
            c, share = self.vote(self.by_pnp[pn_prefix(pn)])
            return c, round(0.6 * share, 2), "nn_part_number_prefix", None
        return ("Other", "Other", "Other / Needs Review", None), 0.0, "unclassified", None

    def package(self, pkg):
        return self.by_pkg[pkg].most_common(1)[0][0] if self.by_pkg.get(pkg) else (pkg or None, None)

def holdout_accuracy(catalog):
    """Subcategory accuracy of unflagged predictions on 10% of part numbers held out."""
    pns = sorted({p["part_number"] for p in catalog})
    random.Random(42).shuffle(pns)
    test = set(pns[: len(pns) // 10])
    clf = Classifier([p for p in catalog if p["part_number"] not in test])
    ok = n = 0
    for p in catalog:
        if p["part_number"] in test:
            c, conf, _, _ = clf.classify(p["part_number"], p["description"])
            if conf >= REVIEW_BELOW:
                n += 1
                ok += c[2] == p["subcategory"]
    return ok / n if n else 0.0

def merge(old, rows):
    clf = Classifier(old)
    by_key = defaultdict(list)
    for p in old:
        by_key[(p["part_number"], p["manufacturer"], p["package"])].append(p)
    used, next_id, out, methods = set(), max(p["id"] for p in old) + 1, [], Counter()
    template = {k: None for p in old for k in p}

    def pick(cands, r):
        tests = (lambda p: p["description"] == r["description"] and p["price_amd"] == num(r["price"]) and p["stock"] == num(r["stock"]),
                 lambda p: p["description"] == r["description"], lambda p: True)
        for t in tests:
            for p in cands:
                if p["id"] not in used and t(p):
                    return p

    for r in rows:
        src = pick(by_key.get((r["name"], r["producer"], r["package"]), []), r)
        if src:
            used.add(src["id"])
            item = copy.deepcopy(src)
        else:
            c, conf, method, same = clf.classify(r["name"], r["description"])
            methods[method] += 1
            pkg_norm, mount = clf.package(r["package"])
            item = dict(template)
            item.update(dict(zip(CLASS, c)))
            item.update(id=next_id, package_normalized=pkg_norm, mounting_type=mount, category_confidence=conf,
                        review_flag=conf < REVIEW_BELOW, classification_method=method,
                        params=copy.deepcopy(same["params"]) if same else {})
            if same:
                item.update(package_normalized=same["package_normalized"], mounting_type=same["mounting_type"])
            item["parameter_count"] = len(item["params"])
            next_id += 1
        item.update(part_number=r["name"], manufacturer=r["producer"], package=r["package"], price_amd=num(r["price"]),
                    stock=num(r["stock"]), description=r["description"], stock_source_raw=None)
        out.append(item)
    out.sort(key=lambda p: p["id"])
    return out, len(old) - len(used), methods

def build_meta(meta_old, out, db_date):
    tax = defaultdict(lambda: defaultdict(Counter))
    for p in out:
        tax[p["category"]][p["family"]][p["subcategory"]] += 1
    total = lambda fams: sum(sum(s.values()) for s in fams.values())
    taxonomy = [{"name": cat, "count": total(fams),
                 "families": [{"name": fam, "count": sum(subs.values()),
                               "subcategories": [{"name": s, "count": n} for s, n in subs.most_common()]}
                              for fam, subs in sorted(fams.items(), key=lambda kv: -sum(kv[1].values()))]}
                for cat, fams in sorted(tax.items(), key=lambda kv: -total(kv[1]))]
    review = sum(bool(p["review_flag"]) for p in out)
    meta = dict(meta_old)
    meta.update(
        products=len(out), categories=len(taxonomy), families=sum(len(t["families"]) for t in taxonomy),
        subcategories=sum(len(f["subcategories"]) for t in taxonomy for f in t["families"]),
        auto_classified=len(out) - review, auto_classified_pct=round(100 * (len(out) - review) / len(out), 2),
        review_queue=review, stock_source_errors=sum(p["stock_source_raw"] is not None for p in out),
        parameter_extraction=dict(sorted(Counter(k for p in out for k, v in (p["params"] or {}).items() if v is not None).items())),
        source_database_date=datetime.datetime.strptime(db_date, "%Y %B %d").date().isoformat(),
        processed_at=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"), taxonomy=taxonomy,
        unclassified_remaining=sum(p.get("classification_method") == "unclassified" for p in out),
        web_reclassified=sum(p.get("classification_method") == "web_part_number_lookup" for p in out))
    return meta

# ---------- main ----------

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("page", type=Path)
    ap.add_argument("--min-ratio", type=float, default=0.8, help="abort if new row count < ratio * old count")
    ap.add_argument("--min-accuracy", type=float, default=0.97, help="abort if hold-out accuracy is lower")
    ap.add_argument("--delay", type=float, default=2.0, help="seconds between searches (--terms mode)")
    ap.add_argument("--terms", action="store_true",
                    help="use the ~160-term search plan instead of the single full-list search")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    page, meta_old, old = read_page(a.page)
    acc = holdout_accuracy(old)
    print(f"catalog: {len(old)} items, database {meta_old.get('source_database_date')}; classifier hold-out accuracy {acc:.1%}")
    if acc < a.min_accuracy:
        raise SystemExit(f"hold-out accuracy {acc:.1%} below {a.min_accuracy:.0%}")
    if a.terms:
        queries = plan_queries(old)
        print(f"searches planned: {len(queries)}")
        db_date, rows = fetch_all(queries, a.delay)
    else:
        # "%%%%" passes the 4-character minimum and the site's search treats '%' as a wildcard,
        # so one request returns the whole list (Nov 2026: 23,476 rows, ~8 MB, ~14 s).
        # The term plan missed ~150 of those rows and gets cut off after 40-50 requests from
        # datacenter addresses. If the site ever stops honouring the wildcard, the row-count
        # check below fails and --terms is the fallback.
        print("full-list search: 1 request")
        db_date, rows = fetch_all([FULL_LIST_QUERY], 0, timeout=300)
    if not db_date:
        raise SystemExit("could not read the database date from sgd.am")
    if len(rows) < a.min_ratio * len(old):
        raise SystemExit(f"only {len(rows)} rows vs {len(old)} before; refusing to publish")
    out, removed, methods = merge(old, rows)
    meta = build_meta(meta_old, out, db_date)
    print(f"sgd.am database {meta['source_database_date']}: {len(out)} rows, {removed} old rows dropped, "
          f"{sum(methods.values())} new {dict(methods)}, review flags {meta['review_queue']}")
    if a.dry_run:
        print("dry run: page not written")
        return
    write_page(a.page, page, meta, out)
    print(f"written {a.page}")

if __name__ == "__main__":
    main()
