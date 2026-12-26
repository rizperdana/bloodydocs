# BloodyDocs Architecture & WASM ABI Specification

## High-Level Data Flow

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Browser Main Thread (web/js/app.js)                                     │
│  • Smart Dropzone, Bento Grid, Visual Page Reorder, Live Preview        │
│  • Holds File / Uint8Array state + Workflow Chaining Queue              │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ postMessage(Transferable ArrayBuffers)
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Web Worker (web/js/worker.js)                                           │
│  • Keeps UI locked at 60fps during multi-MB PDF processing              │
│  • Routes each op via blood-bridge.js:                                  │
│      ├─ Engine = Blood WASM (when bloodydocs.wasm exports op)           │
│      └─ Engine = JS Fallback (pdf-fallback-engine.js)                   │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ Freestanding C-ABI (ptr, len)
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Blood WASM Module (web/wasm/bloodydocs.wasm)                            │
│  • Target: wasm32-unknown-unknown (--emit cdylib --opt 3)               │
│  • Host imports: NONE (new WebAssembly.Instance(mod, {}))               │
│  • Memory: linear memory managed by blood_alloc / blood_free            │
└─────────────────────────────────────────────────────────────────────────┘
```

## Freestanding Blood WASM ABI Contract

Blood passes `[u8]` slices across the WASM C ABI as `(ptr: u32, len: u32)`.
To keep the JS <-> Blood boundary simple, zero-dependency, and binary-safe, BloodyDocs uses a **Length-Prefixed Binary Envelope**:

### Memory Management Exports
| Export | Signature | Purpose |
|---|---|---|
| `memory` | `WebAssembly.Memory` | Shared linear memory |
| `blood_alloc` | `(len: i32, align: i32) -> i32` | Allocate input buffer in WASM memory |
| `blood_free` | `(ptr: i32, len: i32) -> void` | Free input/output buffer |
| `bd_last_result_ptr` | `() -> i32` | Pointer to most recent output payload |
| `bd_last_result_len` | `() -> i32` | Byte length of most recent output payload |
| `bd_last_error_ptr` | `() -> i32` | Pointer to UTF-8 error message on non-zero return |
| `bd_last_error_len` | `() -> i32` | Byte length of error message |

### Operation Exports (Return `0` on success, non-zero error code on failure)
| Export | Input Envelope Format | Output Payload |
|---|---|---|
| `bd_version` | `()` | Packed semver `u32` (`major << 16 \| minor << 8 \| patch`) |
| `bd_inspect_pdf` | `(pdf_ptr, pdf_len)` | UTF-8 JSON metadata & page stats |
| `bd_merge_pdfs` | `(bundle_ptr, bundle_len)` — `[u32 count][u32 len_i, bytes_i]...` | Merged PDF bytes |
| `bd_split_pdf` | `(pdf_ptr, pdf_len, spec_ptr, spec_len)` | Extracted PDF bytes |
| `bd_rotate_pdf` | `(pdf_ptr, pdf_len, degrees_i32, mask_ptr, mask_len)` | Rotated PDF bytes |
| `bd_compress_pdf` | `(pdf_ptr, pdf_len, level_i32)` | Recompressed PDF bytes |
| `bd_strip_metadata` | `(pdf_ptr, pdf_len)` | Sanitized PDF bytes |
| `bd_watermark_pdf` | `(pdf_ptr, pdf_len, opts_json_ptr, opts_json_len)` | Watermarked PDF bytes |

### Multi-File Bundle Binary Framing (`bd_merge_pdfs`)
```text
Offset 0..4   : u32 little-endian file_count (N)
For i in 0..N :
  u32 little-endian byte_len_i
  byte_len_i raw PDF bytes
```
This eliminates multiple WASM heap allocations and lets Blood slice each PDF as an immutable `view [u8]` with zero extra copies.
