# Search

The search box understands part numbers, words and electrical values. All terms must match (AND).
The line under the result heading shows how the query was interpreted.

| Query | Meaning |
|---|---|
| `10k 1% 0603` | 10 kΩ, 1 %, imperial size 0603 |
| `100nF 50V`, `0.1uF`, `100нФ 50В` | value with unit; SI prefixes p n u/µ/мк m k/к M G |
| `4K7`, `4R7`, `1M5`, `4n7` | embedded-prefix notation |
| `>=2A`, `<1%`, `10-50V`, `10..50V` | comparison and range |
| `B3435`, `3435K` | thermistor B-value in kelvin |
| `-40C`, `+105C` | temperature |
| `термистор 10k`, `резистор 0805` | Russian words are translated (list in `src/smart-search.js`, `SS_SYNONYMS`) |
| `LM31T7` | no exact hit → similar part numbers (edit distance 1–2) |

Values are compared against the parsed parameters and against values written in the description
(and in the part number for passives and circuit protection), with a 0.5 % tolerance.
A bare number without unit or prefix (`0603`, `3435`) is treated as text.

## Analogs (≈ button)

The ≈ button next to a part number lists parts in the same subcategory that satisfy:

- equal key value: resistance / capacitance / inductance / frequency for passives, plus dielectric, pitch, contact count and similar
- for semiconductors: resistance (e.g. Rds(on)) ≤ original; capacitance is ignored
- voltage / current / power rating ≥ original (parts without the value are kept)
- tolerance ≤ original; temperature range covering the original's
- same package for surface-mount parts

The criteria are listed above the results. They only use what the source data contains, so check the datasheet before
substituting. For example, NTC thermistor B-values are usually missing from sgd.am descriptions.

## Code

`src/smart-search.js` is the source. `tools/apply_smart_search.py` copies it into the page between the
`smart-search:begin/end` markers. Run it after editing the source:

```sh
python tools/apply_smart_search.py catalog-o1M1onKme4gLOGWPe79HIAH.html
```

The catalog refresh (`docs/REFRESH.md`) only replaces the embedded data, so the search code survives refreshes.
