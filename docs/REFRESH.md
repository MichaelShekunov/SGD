# Catalog refresh

The catalog page `catalog-o1M1onKme4gLOGWPe79HIAH.html` is refreshed from the public stock search at
[sgd.am](https://sgd.am/) by `tools/refresh_catalog.py`. The file name must stay the same, because
external links point to it.

## Schedule

The refresh runs about every 2 weeks (1st and 15th of the month) on a separate server. That server runs
`tools/refresh_catalog.py` in a clone of this repository and pushes the page to `main` when it changed.
GitHub Pages then republishes it.

GitHub-hosted runners can't do this. In three trial runs (Nov 2026), sgd.am stopped answering them after
40-50 searches, while the same searches from a regular connection worked. The workflow
`.github/workflows/refresh-catalog.yml` is therefore manual only (Actions → *Refresh catalog from sgd.am*
→ *Run workflow*). It is kept for testing.

If the published page stops updating, check the date in the page footer ("database YYYY-MM-DD").

## How it works

sgd.am exposes only a search form (minimum 4 characters). Each search returns all matches, uncapped.

1. **Decode** the catalog embedded in the page (gzip + Base64). It serves as the classification base.
2. **Plan searches**: a greedy set cover picks 4+ character terms whose substring matches in part
   number or description cover every known item (about 150 searches).
3. **Fetch** each search (1 s apart) and parse the result table. The run aborts if the number of parsed rows
   differs from the "N records found" figure the site reports.
4. **Merge**
   - A row matching a known item by part number + manufacturer + package keeps that item's id,
     classification and parsed parameters. Price, stock and description are taken from sgd.am.
   - A new row is classified by nearest neighbour. Matches are tried in this order: same part number,
     same description, longest shared comma-prefix of the description, part-number prefix.
     Parameters are only copied from a same-part-number match.
     Confidence below 0.75 sets `review_flag`, shown in the UI as "Review recommended".
   - Items no longer on sgd.am are dropped.
5. **Rebuild** `SGD_META` (counts, taxonomy, database date) and write the page in place.

## Safety checks (the page is left untouched if any fails)

- Classifier accuracy on a 10 % hold-out of the current catalog must be at least 97 %
  (subcategory match, unflagged predictions).
- Every search must parse exactly as many rows as the site reports.
- The new row count must be at least 80 % of the previous count.

## Known limits

- New items that do not share a part number with a known item get no electrical parameters, so
  parametric filters do not find them. Text search and category browsing do.
- Items whose search terms disappear from the catalog could be missed. Coverage is planned from
  the previous catalog, so new items are found only if they contain one of the planned terms. In
  practice the terms are generic ("tor,", "diod", ", 1."), but full coverage is not guaranteed.

## Running locally

```sh
python tools/refresh_catalog.py catalog-o1M1onKme4gLOGWPe79HIAH.html --dry-run
```
