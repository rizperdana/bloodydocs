# BloodyDocs v2 Architecture & Blood WASM ABI

## Execution Topology

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Main Thread SPA (web/js/app.js + canvas-stage.js + workflows.js)           │
│ • Tool Bento + Pinning + ⌘K Command Palette + Custom Workflow Runner       │
│ • Interactive Live Page Canvas (Sign, Crop, Annotate, Redact, Compare)     │
│ • Pure-JS ZIP Writer (zip-writer.js) for Burst Split & Batch Image Export  │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ Transferable ArrayBuffers / Op Calls
                                     ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ Bridge & Worker Layer (web/js/blood-bridge.js + web/js/worker.js)          │
│ • Instantiates bloodydocs.wasm with zero host imports: Instance(mod, {})   │
│ • Marshals (ptr, len) via blood_alloc / blood_free in try/finally          │
│ • Dispatches ported ops -> Blood WASM; unported ops -> pdf-fallback-engine │
│ • Captures live millisecond & byte-delta telemetry                         │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ Freestanding C-ABI
                                     ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ Blood WASM Kernel (blood-core/ -> web/wasm/bloodydocs.wasm)                │
│ • Target: wasm32-unknown-unknown --emit cdylib --opt 3                     │
│ • Modules: parser, writer, ops, crop, repair, nup, diff, pipeline, tests   │
└────────────────────────────────────────────────────────────────────────────┘
```

## Extended WASM C-ABI Exports (v0.3.0)

| Export | Inputs | Output Payload |
|---|---|---|
| `bd_version` | `()` | `u32` packed semver (`0.3.0`) |
| `bd_inspect_pdf` | `(pdf_ptr, pdf_len)` | UTF-8 JSON structure & metadata report |
| `bd_merge_pdfs` | `(bundle_ptr, bundle_len)` | Merged PDF bytes |
| `bd_split_pdf` | `(pdf_ptr, pdf_len, spec_ptr, spec_len)` | Extracted PDF bytes |
| `bd_rotate_pdf` | `(pdf_ptr, pdf_len, deg_i32, spec_ptr, spec_len)` | Rotated PDF bytes |
| `bd_compress_pdf` | `(pdf_ptr, pdf_len, level_i32)` | Flate-recompressed PDF bytes |
| `bd_strip_metadata` | `(pdf_ptr, pdf_len)` | Sanitized PDF bytes |
| `bd_watermark_pdf` | `(pdf_ptr, pdf_len, opts_json_ptr, opts_json_len)` | Watermarked PDF bytes |
| `bd_crop_pdf` | `(pdf_ptr, pdf_len, top, right, bottom, left, spec_ptr, spec_len)` | Cropped PDF bytes (`CropBox` updated) |
| `bd_repair_pdf` | `(pdf_ptr, pdf_len)` | Repaired PDF bytes (clean xref + EOF) |
| `bd_nup_pdf` | `(pdf_ptr, pdf_len, cols_i32, rows_i32, preset_i32)` | N-Up imposed PDF bytes |
| `bd_compare_text` | `(a_ptr, a_len, b_ptr, b_len)` | UTF-8 JSON LCS diff hunks |
| `bd_redact_boxes` | `(pdf_ptr, pdf_len, boxes_json_ptr, boxes_json_len)` | Redacted PDF bytes |
| `bd_run_pipeline` | `(bundle_ptr, bundle_len, plan_json_ptr, plan_json_len)` | Multi-step pipeline output PDF bytes |
