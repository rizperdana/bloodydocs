# AGENTS.md — BloodyDocs Refactor Playbook

Welcome, coding agent. Your mission is to refactor the existing `rizperdana/bloodydocs` repository into **BloodyDocs v2** — a blazing-fast, zero-upload, iLovePDF-class browser PDF studio powered by the **Blood programming language** (`anomalyco/blood`) compiled to freestanding WebAssembly (`wasm32-unknown-unknown`).

## 0. Mandatory Pre-Flight Checks (Do This First)

1. **Inspect the existing `rizperdana/bloodydocs` repo** before deleting or overwriting anything:
   - List all existing PDF tools, Blood modules, JS helpers, and GitHub Pages settings.
   - Preserve any working PDF parsing/manipulation logic already implemented in the repo by porting it into `blood-core/src/pdf/`.
2. **Read Blood's live compiler docs & skill** (Blood is pre-alpha `0.0.x` and syntax shifts rapidly):
   ```bash
   blood --version
   blood guide
   blood guide language
   blood guide ownership
   blood guide effects
   blood guide std
   blood guide traps
   ```
   If the Blood repo is cloned locally, also read `skills/blood/SKILL.md` and `docs/targets.md`.
3. **Verify WebAssembly toolchain**:
   - Confirm `clang` and `wasm-ld` are on `PATH` (set `BLOOD_CC` / `BLOOD_WASM_LD` if versioned, e.g., `clang-20`, `wasm-ld-20`).
   - Confirm `blood check` and `blood test` pass on `blood-core/`.

## 1. Architecture & Non-Negotiable Invariants

- **100% Client-Side Privacy**: Zero bytes of user documents may ever leave the browser. No analytics trackers, no server uploads.
- **Blood WASM First, Graceful Fallback Always**:
  - Every document operation is exposed over a single flat C-ABI in `blood-core/src/lib.blood`.
  - `web/js/blood-bridge.js` loads `web/wasm/bloodydocs.wasm` inside `web/js/worker.js` (so the main thread stays at 60fps).
  - Until a specific op is migrated to Blood WASM (or if the user previews without compiling WASM), `web/js/pdf-fallback-engine.js` transparently handles the op. Track migration progress in `OP_ENGINE_MAP` inside `blood-bridge.js`.
- **Single-Copy Memory Discipline**:
  - Blood owns no GC and no lifetime annotations; use `view [u8]` for read-only PDF slices and explicit `mut` / `move` ownership transitions for output buffers.
  - Cross the WASM boundary with `(ptr, len)` pairs using `blood_alloc` / `blood_free`. Always free temporary buffers in `finally {}` blocks on the JS side.
- **No Unaudited Crypto Claims**:
  - Blood's pre-alpha `std.crypto` is unaudited. Do NOT claim production cryptographic PDF encryption from Blood's stdlib yet; frame security tools honestly as "Sanitize / Strip Metadata / Flatten" until audited crypto is available.

## 2. Step-by-Step Refactor Execution Plan

### Phase 1 — Align Blood Syntax & Compile Minimal WASM Kernel
1. Update `workspace.blood` and `blood-core/package.blood` to match your installed `blood --version` manifest schema (verify via `blood new _tmp_probe`).
2. Verify the exact `@export` / freestanding WASM export syntax in your Blood release (check `bench/wasm/blood/bench.blood` or `blood guide`).
3. Run:
   ```bash
   blood check blood-core/
   blood test blood-core/
   ./scripts/build-wasm.sh
   ```
4. Confirm `web/wasm/bloodydocs.wasm` builds cleanly and `web/js/blood-bridge.js` switches the UI badge from **JS Fallback** to **Blood WASM**.

### Phase 2 — Port Core PDF Operations to Blood (Priority Order)
Migrate operations one by one, comparing byte/page-count parity against the JS fallback:
1. `bd_inspect_pdf` — Parse `%PDF-x.y`, trailer, xref, page count, `/Info` metadata, file stats.
2. `bd_merge_pdfs` — Renumber indirect objects, combine `/Pages` trees, rebuild clean xref + trailer.
3. `bd_split_pdf` — Parse page range specs (`1-3, 5, 8-10`), trace reachable indirect object closure, emit valid sub-PDF.
4. `bd_rotate_pdf` — Mutate `/Rotate` entry on selected page dicts (`(old + delta) % 360`).
5. `bd_strip_metadata` — Remove `/Info`, `/Metadata` (XMP), `/JavaScript`, `/OpenAction`, and custom annotations.
6. `bd_compress_pdf` — Recompress uncompressed content streams using `std.compress` (FlateDecode) and prune unreferenced objects.
7. `bd_watermark_pdf` & `bd_page_numbers` — Inject clean PDF content streams & `/ExtGState` alpha dictionaries.
8. `bd_images_to_pdf` — Embed raw JPEG (`/DCTDecode`) and PNG (`/FlateDecode` + alpha SMask) into PDF `/Image` XObjects.

### Phase 3 — Property-Based Verification (Blood's Superpower)
Before marking any Blood PDF op complete, add shrinking property tests in `blood-core/src/pdf/tests.blood` using `std.Tape`:
- `merge(a, b).page_count == a.page_count + b.page_count`
- `rotate(pdf, 90)` applied 4 times yields original rotation states
- `parse_page_ranges(random_ascii)` never panics or loops infinitely
- `strip_metadata(pdf)` removes `/Author`, `/Creator`, `/Producer`, `/Metadata` keys while preserving page count

### Phase 4 — Polish UI/UX & Deploy to GitHub Pages
1. Verify all 12 tools in `web/` on desktop (1440px) and mobile (390px) viewports in both **Crimson Obsidian (Dark)** and **Paper Ink (Light)** themes.
2. Verify **Universal Smart Dropzone** (dropping 2+ PDFs suggests Merge; 1 PDF suggests Split/Compress/Rotate; images suggest Images-to-PDF).
3. Verify **Workflow Chaining** ("Send result directly to another tool" without re-downloading/re-uploading).
4. Verify `⌘K` / `Ctrl+K` Command Palette and Engine Diagnostics modal.
5. Push and verify `.github/workflows/deploy-pages.yml` publishes `web/` cleanly to `https://rizperdana.github.io/bloodydocs/`.

## 3. Directory Map

```text
.
├── AGENTS.md                       # You are here
├── README.md                       # Project overview & quickstart
├── workspace.blood                 # Blood workspace manifest
├── blood-core/                     # Native & WASM PDF engine written in Blood
│   ├── package.blood
│   └── src/
│       ├── lib.blood               # WASM C-ABI exports & buffer protocol
│       └── pdf/
│           ├── parser.blood        # Zero-copy PDF tokenizer, xref & page tree parser
│           ├── writer.blood        # PDF 1.7 serializer & Flate stream writer
│           ├── ops.blood           # Merge, Split, Rotate, Compress, Watermark, Sanitize
│           └── tests.blood         # Property-based tests with std.Tape shrinking
├── web/                            # Zero-build-step modern SPA (GitHub Pages root)
│   ├── index.html                  # App shell, Hero Dropzone, 12-Tool Bento, Studio Workspace
│   ├── styles/
│   │   ├── tokens.css              # Crimson Obsidian & Paper Ink design tokens
│   │   └── app.css                 # Layout, bento cards, studio, animations, responsive
│   ├── js/
│   │   ├── tools-registry.js       # Declarative registry for all 12 PDF tools
│   │   ├── blood-bridge.js         # Freestanding Blood WASM loader & C-ABI marshaller
│   │   ├── pdf-fallback-engine.js  # Full working JS fallback engine (pdf-lib + pure JS)
│   │   ├── worker.js               # Off-main-thread execution worker
│   │   └── app.js                  # Reactive SPA controller, chaining, ⌘K palette, previews
│   └── wasm/                       # Build output target for bloodydocs.wasm
├── scripts/
│   ├── build-wasm.sh               # Compiles Blood -> wasm32-unknown-unknown + gzip report
│   └── dev.sh                      # Local preview server
├── docs/
│   ├── ARCHITECTURE.md             # WASM ABI & worker pipeline spec
│   └── DESIGN_SYSTEM.md            # Visual & UX craft guidelines
└── .github/workflows/
    └── deploy-pages.yml            # CI: blood test -> wasm build -> GitHub Pages deploy
```
