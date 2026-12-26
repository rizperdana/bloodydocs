# BloodyDocs Design System ("Crimson Obsidian")

## Aesthetic Direction
iLovePDF succeeded because its tool grid is instantly scannable and zero-friction — but its visual language feels dated and ad-heavy. BloodyDocs keeps the **instant scannability** while elevating the interface to a **pro-grade developer & creative studio** aesthetic:

- **Signature Palette**:
  - **Dark Mode (Default — Crimson Obsidian)**: Deep ink canvas `#09090B`, elevated cards `#111116`, subtle glass borders `rgba(255,255,255,0.08)`, primary blood-ruby accent `#F43F5E` (hover `#FB7185`, glow `rgba(244, 63, 94, 0.22)`).
  - **Light Mode (Paper Ink)**: Warm alabaster `#F8F8FA`, crisp paper cards `#FFFFFF`, slate-ink typography `#0F172A`, refined crimson accent `#E11D48`.
- **Category Accent System** (subtle left/icon accents, never garish):
  - **Organize**: Crimson `#F43F5E`
  - **Optimize**: Amber `#F59E0B`
  - **Convert**: Cyan `#06B6D4`
  - **Edit & Secure**: Violet `#8B5CF6`
- **Typography**:
  - Display & Headings: `Space Grotesk` (fallback: `Inter`, system sans) — geometric, crisp, technical.
  - Body UI: `Inter` / system UI — ultra-legible at small sizes.
  - Telemetry, Byte Sizes, Page Specs, WASM Stats: `JetBrains Mono` / monospace with `font-variant-numeric: tabular-nums`.

## UX Differentiators
1. **Drop-First Intelligence**: Users shouldn't have to hunt for a tool before dropping files. The hero dropzone accepts PDFs/images immediately and suggests the highest-probability actions.
2. **Tool Chaining**: Every result card includes a **"Continue with..."** bar (e.g., after merging, jump straight into Compress, Watermark, or Page Numbers with one click).
3. **Engine Transparency**: A subtle status pill in the top bar shows whether the active engine is **Blood WASM** or **JS Fallback**, along with live millisecond timings and a `0 B uploaded` privacy guarantee.
4. **Keyboard Speed**: `⌘K` / `Ctrl+K` opens the Command Palette from anywhere; `Esc` returns to the tool grid or closes modals.
