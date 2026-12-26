# AGENTS.md — BloodyDocs v2 (Full iLovePDF-Class Enhancement Playbook)

Welcome, coding agent. Your mission is to upgrade the existing `rizperdana/bloodydocs` repository with the **BloodyDocs v2 Enhancement Kit** — expanding BloodyDocs into a **22-tool, local-first, iLovePDF-class PDF studio** with **Custom Reusable Workflows**, **Interactive Live Page Canvas** (e-Sign, Crop, Annotate, Redact), **Side-by-Side PDF Compare**, **PDF to Markdown (LLM-ready)**, **Fillable PDF Forms**, **N-Up / Resize**, **Repair PDF**, and **Zero-Dependency Batch ZIP Export**, all architected around the **Blood programming language** (`anomalyco/blood`) compiled to freestanding WebAssembly (`wasm32-unknown-unknown`).

## 0. Mandatory Pre-Flight Audit (Before Changing Any Files)

1. **Inspect the current `rizperdana/bloodydocs` repository**:
   - Run `git status` and list all existing files, routes, custom styles, and Blood `.blood` modules already implemented by the user.
   - Create a dedicated feature branch: `git checkout -b feat/bloodydocs-v2-suite`.
   - Identify any working Blood WASM functions, custom branding, or GitHub Pages configs (`CNAME`, base path, `index.html` links) that must be preserved.
2. **Sync with the installed Blood compiler** (Blood is pre-alpha `0.0.x` and syntax evolves):
   ```bash
   blood --version
   blood guide
   blood guide language
   blood guide ownership
   blood guide effects
   blood guide std
   blood guide traps
   ```
   Also inspect `skills/blood/SKILL.md` and `docs/targets.md` if Blood's repo is available locally.
3. **Verify WASM build dependencies**:
   - Check `clang` and `wasm-ld` (`BLOOD_CC` / `BLOOD_WASM_LD` if version-suffixed).
   - Check `wasm-opt` (optional binaryen size pass).

## 1. Architecture & Non-Negotiable Invariants

- **100% Zero-Upload Privacy**: Every PDF, image, signature, form entry, and redaction stays strictly in browser RAM. Zero backend uploads, zero third-party telemetry.
- **Blood WASM First, Full JS Fallback Always**:
  - `blood-core/src/lib.blood` exports a flat freestanding C-ABI (`wasm32-unknown-unknown`, zero host imports).
  - `web/js/blood-bridge.js` loads `web/wasm/bloodydocs.wasm`, dispatches ported ops to Blood WASM, and transparently falls back to `web/js/pdf-fallback-engine.js` for any op not yet exported.
  - Every single one of the **22 tools + Custom Workflows** already works end-to-end via the local fallback engine on day 1.
- **Honest Cryptography Boundary**:
  - Blood's pre-alpha `std.crypto` is unaudited. Never claim audited PDF encryption from Blood stdlib; keep security tooling focused on **Redact PDF (rasterized burn-in)**, **Sanitize & Flatten**, and **Repair PDF**.
- **True Destructive Redaction**:
  - When redacting a PDF, never merely draw a black vector rectangle over selectable text (text underneath could still be copied!). Rasterize redacted pages with black boxes burned into pixels (or strip underlying text operators in Blood WASM).

## 2. Complete Feature Scope (22 Tools + 5 Power Platform Features)

### Tools Added / Upgraded in v2
| # | Tool ID | Category | Key Capabilities | Blood WASM Export |
|---|---|---|---|---|
| 1 | `merge` | Organize | Drag-sort, A–Z / Z–A / Size / Reverse sort, batch fuse | `bd_merge_pdfs` |
| 2 | `split` | Organize | Page ranges, Split Every N Pages (ZIP), Burst All Pages (ZIP) | `bd_split_pdf` |
| 3 | `organize` | Organize | Visual page tiles: reorder, rotate 90°, duplicate, delete | `bd_split_pdf` |
| 4 | `nup` | Organize | **NEW** 2-up / 4-up / 6-up sheet imposition + uniform A4/Letter resize | `bd_nup_pdf` |
| 5 | `compress` | Optimize | Light / Balanced / Max profiles + optional metadata strip | `bd_compress_pdf` |
| 6 | `repair` | Optimize | **NEW** Truncated tail repair, header alignment, xref rebuild + diagnostics | `bd_repair_pdf` |
| 7 | `inspect` | Optimize | Full PDF structure audit + editable Title/Author/Subject/Keywords | `bd_inspect_pdf` |
| 8 | `images-to-pdf` | Convert | JPG/PNG/WebP -> PDF with A4/Letter/Fit, margins, orientation, sort | `bd_images_to_pdf` |
| 9 | `pdf-to-images` | Convert | High-DPI PNG/JPEG render + **Download All as ZIP** | client canvas |
| 10 | `pdf-to-markdown` | Convert | **NEW** Heading-aware Markdown export + "Copy for LLM" | `bd_extract_markdown` |
| 11 | `html-to-pdf` | Convert | **NEW** Paste HTML/Markdown or drop `.md`/`.html` -> styled PDF | client canvas/pdf |
| 12 | `extract-text` | Convert | Page-by-page text extraction + Copy / `.txt` export | client / pdfjs |
| 13 | `sign` | Edit & Sign | **NEW** Interactive e-Sign: Draw Pad, Typed Script, or Image + live page placement | client + `bd_watermark_pdf` |
| 14 | `edit` | Edit & Sign | **NEW** Visual PDF Editor: stamp text, highlights, arrows, boxes, status stamps on live page | client + `bd_watermark_pdf` |
| 15 | `crop` | Edit & Sign | **NEW** Interactive margin cropper (Top/Right/Bottom/Left) + live preview overlay | `bd_crop_pdf` |
| 16 | `watermark` | Edit & Sign | **UPGRADED** Text OR Logo Image watermark, 9-point grid, tiled mode, opacity, angle | `bd_watermark_pdf` |
| 17 | `page-numbers` | Edit & Sign | 9-point grid, custom format (`Page 1 of N`, `1 / N`, `1`, custom prefix), start offset | `bd_watermark_pdf` |
| 18 | `rotate` | Edit & Sign | Lossless 90°/180°/270° rotation on all or selected page ranges | `bd_rotate_pdf` |
| 19 | `forms` | Edit & Sign | **NEW** Auto-detect & fill existing AcroForm fields OR add new fillable text/checkbox fields | client pdf-lib |
| 20 | `redact` | Security & Dev | **NEW** Interactive drag-to-redact boxes + regex auto-redaction (emails/phones/SSN) with burn-in | `bd_redact_boxes` |
| 21 | `compare` | Security & Dev | **NEW** Side-by-side visual page compare + line-by-line text diff viewer | `bd_compare_text` |
| 22 | `sanitize` | Security & Dev | Strip `/Info`, XMP `/Metadata`, `/JavaScript`, `/OpenAction`, flatten AcroForms | `bd_strip_metadata` |

### Platform Capabilities Added in v2
1. **Custom Reusable Workflows (`web/js/workflows.js`)**: Chain multiple PDF ops into saved multi-step recipes (includes 4 built-in presets + custom builder saved in `localStorage`).
2. **Interactive Live Canvas (`web/js/canvas-stage.js`)**: Renders real PDF pages via PDF.js (with clean vector preview fallback offline) for Sign, Crop, Edit/Annotate, Redact, and Compare.
3. **Zero-Dependency ZIP Builder (`web/js/zip-writer.js`)**: Pure-JS ZIP with IEEE CRC-32 so Burst Split, Fixed-Chunk Split, and PDF-to-Images Download All work offline with zero external ZIP dependencies.
4. **Tool Pinning (Favorites) + File Queue Sorting**: Pin favorite tools to the top of the home grid; sort multi-file queues A–Z, Z–A, by Size, or Reverse.
5. **Instant Tool Chaining + `⌘K` Command Palette + Engine Diagnostics**: Send any result directly to the next tool in RAM, jump anywhere via `⌘K`, and benchmark Blood WASM vs JS Fallback live.

## 3. Phased Execution Checklist for Coding Agent

### Phase 1 — Integrate v2 Files & Preserve Existing Work
1. Diff existing `rizperdana/bloodydocs` against `bloodydocs-v2/`.
2. Merge `web/`, `blood-core/`, `scripts/`, `docs/`, and `.github/workflows/deploy-pages.yml` into the repo root without losing any existing user Blood code.
3. Verify `./scripts/dev.sh` serves `web/` cleanly and all 22 tools + Workflows load with zero console errors.

### Phase 2 — Align Blood Core & Build `bloodydocs.wasm`
1. Update `workspace.blood`, `blood-core/package.blood`, and `@export` attributes to match your installed `blood --version`.
2. Run:
   ```bash
   blood check blood-core/
   blood test blood-core/
   ./scripts/build-wasm.sh
   ```
3. Verify `web/wasm/bloodydocs.wasm` instantiates in `web/js/blood-bridge.js` and flips the navbar status pill to **Blood WASM**.

### Phase 3 — Incrementally Port Core PDF Ops to Blood WASM
Migrate ops in priority order, verifying byte/page-count parity against `pdf-fallback-engine.js`:
1. `bd_inspect_pdf` (`parser.blood`)
2. `bd_repair_pdf` (`repair.blood`)
3. `bd_crop_pdf` (`crop.blood`)
4. `bd_rotate_pdf` (`ops.blood`)
5. `bd_merge_pdfs` & `bd_split_pdf` (`ops.blood` + `writer.blood`)
6. `bd_nup_pdf` (`nup.blood`)
7. `bd_strip_metadata` & `bd_compress_pdf` (`ops.blood` + `std.compress`)
8. `bd_compare_text` (`diff.blood`)
9. `bd_run_pipeline` (`pipeline.blood`) — execute multi-step workflows inside a single WASM linear-memory pass with zero JS round-trips!

### Phase 4 — Property Tests (`std.Tape`) & Worker Offloading
1. Ensure all tests in `blood-core/src/pdf/tests.blood` pass with shrinking enabled.
2. Route heavy binary calls from `app.js` through `web/js/worker.js` using `Transferable` `ArrayBuffer`s so multi-MB PDFs keep the UI locked at 60fps.
3. Verify responsive layouts on desktop (1440px) and mobile (390px) in both Dark (**Crimson Obsidian**) and Light (**Paper Ink**) themes.
4. Confirm `.github/workflows/deploy-pages.yml` deploys cleanly to `https://rizperdana.github.io/bloodydocs/`.
