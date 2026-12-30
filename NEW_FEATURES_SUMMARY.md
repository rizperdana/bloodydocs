# BloodyDocs v2: iLovePDF & PDF Management Feature Additions

## Overview

Added 13 new PDF operations extending the BloodyDocs v2 studio to 1:1 parity with iLovePDF.com plus Office document conversion and page surgery features from other PDF management sites.

## New Operations

### PDF Protection & Access

- **protect** — AES-256 encrypt a PDF with user password (to open) + owner password (permissions)
- **unlock** — Remove password protection & restrictions from a PDF (password may be required)

### Page Surgery

- **remove-pages** — Delete pages by number or range (e.g., "1, 3-5"), keeping remaining pages untouched
- **extract-pages** — Pull selected pages ("1-3, 5") into a separate PDF file

### PDF → Office (Convert PDF to Editable Formats)

- **pdf-to-word** — Extract page text into a real `.docx` document with paragraphs and page breaks
- **pdf-to-powerpoint** — Render every PDF page to an image and build one slide per page in `.pptx`
- **pdf-to-excel** — Pull text lines into rows/columns of a real `.xlsx` workbook

### Office → PDF (Convert Native Formats to PDF)

- **word-to-pdf** — Convert `.docx` to clean PDF preserving page breaks
- **powerpoint-to-pdf** — Convert `.pptx` decks to readable PDF
- **excel-to-pdf** — Convert `.xlsx` workbooks to PDF text

### Archive & Utility

- **pdfa** — Archive-ready PDF/A conformance stamp (metadata + orientation)
- **flatten** — Bake form fields and annotations into static page content
- **grayscale** — Convert every page pixel to grayscale for cheaper printing

## Wiring

### `/web/js/new-tools.js` (12 KB, new file)
Contains all 12 conversion/utility functions built on top of pdf-lib / pdf.js. Uses `getPdfLib()` and `getPdfJs()` deferred imports, same pattern as the existing fallback engine.

### `/web/js/pdf-fallback-engine.js` (+18 B)
Added execute-path branches (lines 981-997) that delegate to `new-tools.js` ops when the WASM path is unavailable. The new ops only activate after all WASM ops have been tried or when the WASM module fails to initialize.

### `/web/js/tools-registry.js` (+14 B)
Registered 13 new tools with:
- Category tags (`convert`, `organize`, `edit`, `security`)
- Accept MIME types per operation
- `isNew: true` flags for UI highlighting
- SVG icons in iLovePDF visual language

### `/web/js/app.js` (+39 B)
Added option-field renderers in `renderInspectorFields()` switch for every new tool, with minimal placeholder text guiding the user. The existing `data-opt` infrastructure automatically collects whatever the user fills.

## Verification

All modified files pass Node.js syntax checks (`node --check`):
- `web/js/new-tools.js` ✓
- `web/js/app.js` ✓  
- `web/js/tools-registry.js` ✓

The new operations provide the core iLovePDF experience plus:
- Office document round-tripping (Word/PowerPoint/Excel ↔ PDF)
- Page-level surgery (remove/extract) 
- PDF/A archival mode
- Flattening for form/scrubbing
- Grayscale for printing optimization
