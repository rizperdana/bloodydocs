# BloodyDocs

Browser PDF workbench built on the [Blood](https://blood-lang.org) language. The engine is pure Blood compiled to WebAssembly; files never leave the tab.

Live: https://rizperdana.github.io/bloodydocs/

## What it does

A tool hub (iLovePDF-style) with 11 tools, each a hashtag route `#/tool/<id>`:

| Tool | What it does |
|---|---|
| Merge PDF | Combine PDFs and images into one document |
| Split PDF | Every page (ZIP) or custom ranges |
| Compress PDF | Re-deflate streams at level 9 |
| Rotate PDF | Rotate all or single pages |
| Crop PDF | Trim margins in points |
| Resize PDF | Fit to A4 / Letter / custom, contain or stretch |
| Watermark PDF | Diagonal text watermark, colour, opacity, angle |
| Page numbers | `{n}` / `{t}` label, size, colour, 6 positions |
| Image to PDF | JPG, PNG, WebP, GIF, BMP, QOI to A4/Letter/custom |
| Extract text | Raw text layer to `.txt` |
| Edit pages | Reorder, rotate, duplicate, remove pages |

Limits follow the `pkg/pdf` bounds: 512 MB input, PDF 1.4–1.7, no encrypted files, raw text layer only.

## Layout

```
core/        Blood library (caps: []), compiled to wasm
  util.blood      number/JSON/name helpers
  geom.blood      page boxes and rotation
  builder.blood   PDF 1.7 writer with per-page geometry plans
  ops.blood       session, plan parser, bd_* exports
  types.blood     DocEntry / ImgEntry
cli/         native dev harness (same session API)
web/         static site served by GitHub Pages
dist/        built bloodydocs.wasm
```

## Build

```sh
export PATH="$HOME/.blood/bin:$PATH"
blood check
blood test
blood build bloodydocs.root -o dist/bloodydocs.wasm --emit cdylib --target wasm32-unknown-unknown
cp dist/bloodydocs.wasm web/bloodydocs.wasm
```

Dependencies: `pdf`, `zip`, `image` from Blood v0.0.23.

## Plan format

`bd_build` takes a line-oriented plan:

```
compress=2            # 0 copy, 1 deflate unfiltered, 2 recompress FlateDecode
bg=FFFFFF
wm=on,text,size,RRGGBB,alpha,angle   # watermark stamp
num=on,text,size,RRGGBB,alpha,pos    # page numbers; text may use {n} and {t}
file=out.pdf          # next page lines go into this output (1 file → PDF, >1 → ZIP)
p=doc,page,rot,cx0,cy0,cx1,cy1,outW,outH,stretch,dropAnnots   # 1-based doc/page
b=width,height,RRGGBB  # blank page
i=img,w,h,stretch,pad  # image page
```

## Test

```sh
node test_wasm.mjs   # wasm ABI smoke test in Node
node test_stamp.mjs  # watermark + page number stamps, checked with pdfinfo/gs/pdftotext
node test_ui.mjs     # all 11 tools in the browser (puppeteer-core, local Chromium)
```
