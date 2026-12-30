# BloodyDocs v2

**35-tool, zero-upload, local-first PDF studio powered by the Blood programming language + WebAssembly.**

Built as an ultra-fast, ad-free, privacy-first alternative to iLovePDF — featuring a Crimson Obsidian studio interface, **Custom Reusable Workflows**, **Interactive Live Page Canvas** (e-Sign, Crop, Annotate, Redact), **Side-by-Side PDF Compare**, **LLM-Ready PDF to Markdown**, **Fillable Forms**, and a freestanding WebAssembly engine written in [Blood](https://github.com/anomalyco/blood).

## What's Included (35 Tools Across 5 Categories)

- **Organize**: Merge PDF (with A–Z / Z–A / Size / Drag sort), Split PDF (Range, Fixed Chunks ZIP, Burst All Pages ZIP), Organize Pages (visual tiles), **N-Up & Resize** (2-up / 4-up / 6-up / uniform A4 or Letter), **Remove Pages**, **Extract Pages**, **Flatten PDF**.
- **Optimize**: Compress PDF, **Repair PDF** (xref & tail recovery), Inspect & Metadata Editor.
- **Convert**: Images to PDF, PDF to Images (with 1-click Download All ZIP), **PDF to Markdown** (heading-aware + Copy for LLM), **HTML / Markdown to PDF**, Extract Text, **Word to PDF**, **PDF to Word**, **PowerPoint to PDF**, **PDF to PowerPoint**, **Excel to PDF**, **PDF to Excel**, **PDF to PDF/A**.
- **Edit & Sign**: **Sign PDF** (Draw / Type / Upload signature onto live page preview), **Edit & Annotate PDF** (text, highlights, stamps, boxes, arrows), **Crop PDF** (live margin overlay), Watermark (Text **or Logo Image**), Page Numbers (9-point grid), Rotate PDF, **PDF Forms** (auto-detect & fill or create fillable fields), **Grayscale PDF**.
- **Security & Dev**: **Redact PDF** (interactive box selection + Email/Phone/SSN regex burn-in), **Compare PDF** (side-by-side visual + text diff), Sanitize & Flatten, **Protect PDF** (AES-256 password), **Unlock PDF**.
- **Custom Workflows**: Build & save multi-step PDF automation pipelines (e.g. *Merge -> Compress -> Page Numbers -> Watermark -> Sanitize*) and run them in one click.

## Quick Start

```bash
# 1. Run the studio locally right now (zero build step)
./scripts/dev.sh
# -> http://localhost:4173

# 2. Compile & test the freestanding Blood WebAssembly core
blood check blood-core/
blood test blood-core/
./scripts/build-wasm.sh
```

## Working With a Coding Agent
Point Claude Code, OpenCode, Cursor, or Codex directly at `AGENTS.md` for the full phased refactor plan, ABI specs, and property-test gates.
