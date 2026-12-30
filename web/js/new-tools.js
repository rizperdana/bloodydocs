/**
 * iLovePDF-parity extras that need more than plain PDF surgery:
 *   protect/unlock (password), page removal, PDF -> Office, Office -> PDF,
 *   PDF/A conformance stamp, and utility flatten + grayscale.
 * Runs 100% in-browser; heavy work is delegated to the shared PDF.js / pdf-lib loaders.
 */
import { getPdfLib, getPdfJs, parsePageRangeSpec } from './pdf-fallback-engine.js';

let zipWriterPromise = null;
function getZipWriter() {
  if (!zipWriterPromise) zipWriterPromise = import('./zip-writer.js');
  return zipWriterPromise;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function stripExt(name = 'document.pdf') {
  return name.replace(/\.[^.]+$/, '');
}

function xmlEsc(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function xmlDecEsc(s = '') {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Extracts readable text lines grouped by page from a PDF. */
export async function extractPagesText(pdfBytes) {
  const pdfjs = await getPdfJs();
  const doc = await pdfjs.getDocument({ data: pdfBytes.slice() }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    // Group items by their baseline (y) so paragraphs stay readable.
    const rows = new Map();
    for (const item of content.items) {
      const y = Math.round(item.transform[5]);
      const key = Math.round(y / 3);
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(item.str);
    }
    const lines = [...rows.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([, parts]) => parts.join(' ').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    pages.push(lines);
  }
  return pages;
}

// ---------------------------------------------------------------
// PROTECT / UNLOCK
// ---------------------------------------------------------------
export async function protectPdf(bytes, { userPassword = '', ownerPassword = '', allowPrinting = true, allowCopying = false, allowModifying = false } = {}) {
  const pdf = await getPdfLib();
  const { PDFDocument } = pdf;
  if (!userPassword && !ownerPassword) {
    throw new Error('Enter at least a user or owner password to protect the PDF.');
  }
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  doc.setProducer('BloodyDocs v2 Studio');
  doc.encrypt({
    userPassword: userPassword || undefined,
    ownerPassword: ownerPassword || userPassword || undefined,
    permissions: {
      printing: allowPrinting ? 'highResolution' : false,
      copying: allowCopying,
      modifying: allowModifying,
      annotating: allowModifying,
      fillingForms: true,
      contentAccessibility: true,
      documentAssembly: allowModifying,
    },
  });
  const outBytes = await doc.save({ useObjectStreams: false });
  return { bytes: outBytes, filename: `${stripExt('document.pdf')}-protected.pdf` };
}

export async function unlockPdf(bytes, { password = '' } = {}) {
  const pdf = await getPdfLib();
  const { PDFDocument } = pdf;
  let doc;
  if (password) {
    doc = await PDFDocument.load(bytes, { password });
  } else {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  }
  const out = await PDFDocument.create();
  const copied = await out.copyPages(doc, doc.getPageIndices());
  copied.forEach((p) => out.addPage(p));
  out.setProducer('BloodyDocs v2 Studio');
  const outBytes = await out.save({ useObjectStreams: true });
  return { bytes: outBytes, filename: `${stripExt('document.pdf')}-unlocked.pdf` };
}

// ---------------------------------------------------------------
// REMOVE / EXTRACT PAGES
// ---------------------------------------------------------------
export async function removePages(bytes, { pages = [] } = {}) {
  const { PDFDocument } = await getPdfLib();
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const total = src.getPageCount();
  let list;
  if (typeof pages === 'string') {
    // Spec like "1, 3-5" — reuse the range parser to get 0-based indices.
    list = parsePageRangeSpec(pages, total).map((n) => n + 1);
  } else {
    list = Array.isArray(pages) ? pages : [pages];
  }
  const drop = new Set(
    list.map((n) => Number(n) - 1).filter((n) => n >= 0 && n < total)
  );
  const keep = src.getPageIndices().filter((i) => !drop.has(i));
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, keep);
  copied.forEach((p) => out.addPage(p));
  const outBytes = await out.save({ useObjectStreams: true });
  return { bytes: outBytes, filename: `${stripExt('document.pdf')}-removed.pdf`, kept: keep.length };
}

export async function extractPages(bytes, { range = '' } = {}) {
  const { PDFDocument } = await getPdfLib();
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const total = src.getPageCount();
  const indices = parsePageRangeSpec(range, total);
  if (!indices.length) throw new Error('Range selected no pages.');
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, indices);
  copied.forEach((p) => out.addPage(p));
  const outBytes = await out.save({ useObjectStreams: true });
  return { bytes: outBytes, filename: `${stripExt('document.pdf')}-extracted.pdf` };
}

// ---------------------------------------------------------------
// PDF -> WORD (.docx)
// ---------------------------------------------------------------
export async function pdfToDocx(bytes) {
  const { buildZipBytes } = await getZipWriter();
  const pages = await extractPagesText(bytes);
  const body = pages
    .map((lines, i) => {
      const paras = lines
        .map((ln) => {
          // Simple heading heuristic: short, all-caps or title-like lines.
          const isHeading = ln.length < 80 && /^[A-Z0-9][^.!?]*$/.test(ln) && ln.length > 3 && ln === ln.toUpperCase();
          const style = isHeading
            ? '<w:pStyle w:val="Heading1"/>'
            : '';
          return `<w:p><w:pPr>${style}</w:pPr><w:r><w:t xml:space="preserve">${xmlEsc(ln)}</w:t></w:r></w:p>`;
        })
        .join('\n      ');
      const pageBreak = i < pages.length - 1 ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : '';
      return `<w:p><w:r><w:t xml:space="preserve">${paras || ''}</w:t></w:r></w:p>${pageBreak}`;
    })
    .join('\n      ');

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
      ${body || '<w:p/>'}
  </w:body>
</w:document>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
</w:styles>`;

  const zip = buildZipBytes([
    { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
    { name: '_rels/.rels', data: enc.encode(rels) },
    { name: 'word/_rels/document.xml.rels', data: enc.encode(docRels) },
    { name: 'word/styles.xml', data: enc.encode(styles) },
    { name: 'word/document.xml', data: enc.encode(documentXml) },
  ]);
  return { kind: 'file', bytes: zip, filename: `${stripExt('document.pdf')}.docx`, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
}

// ---------------------------------------------------------------
// PDF -> POWERPOINT (.pptx)
// ---------------------------------------------------------------
export async function pdfToPptx(bytes) {
  const { buildZipBytes } = await getZipWriter();
  const pdfjs = await getPdfJs();
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;

  const slides = [];

  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1.5 });
    const canvas = document.createElement('canvas');
    canvas.width = vp.width;
    canvas.height = vp.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    const dataUrl = canvas.toDataURL('image/png');
    const b64 = dataUrl.split(',')[1];
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const imgName = `image${i}.png`;
    slides.push({ idx: i, imgName, imgBytes: bin, w: vp.width, h: vp.height });
  }

  const slideXml = (s) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
       xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="2" name="Page ${s.idx}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="6858000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;

  const slideRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
</Relationships>`;

  const presentationXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>${slides.map((s) => `<p:sldId id="${255 + s.idx}" r:id="rId${s.idx + 2}"/>`).join('')}</p:sldIdLst>
  <p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`;

  const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  ${slides.map((s) => `<Relationship Id="rId${s.idx + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${s.idx}.xml"/>`).join('')}
</Relationships>`;

  const entries = [
    { name: '[Content_Types].xml', data: enc.encode(contentTypesPptx(slides.length)) },
    { name: '_rels/.rels', data: enc.encode(pptxRootRels()) },
    { name: 'ppt/presentation.xml', data: enc.encode(presentationXml) },
    { name: 'ppt/_rels/presentation.xml.rels', data: enc.encode(presRels) },
    { name: 'ppt/slides/_rels/slide1.xml.rels', data: enc.encode(slideRelsXml) },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: enc.encode(pptMasterXml()) },
  ];
  for (const s of slides) {
    entries.push({ name: `ppt/slides/slide${s.idx}.xml`, data: enc.encode(slideXml(s)) });
    entries.push({ name: `ppt/media/image${s.idx}.png`, data: s.imgBytes });
  }
  const zip = buildZipBytes(entries);
  return { kind: 'file', bytes: zip, filename: `${stripExt('document.pdf')}.pptx`, mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
}

function contentTypesPptx(n) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  ${Array.from({ length: n }, (_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}
</Types>`;
}
function pptxRootRels() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;
}
function pptMasterXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
             xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
             xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`;
}

// ---------------------------------------------------------------
// PDF -> EXCEL (.xlsx) : CSV table per page (lines split on 2+ spaces or tabs)
// ---------------------------------------------------------------
export async function pdfToXlsx(bytes) {
  const { buildZipBytes } = await getZipWriter();
  const pages = await extractPagesText(bytes);
  const sheetRows = [];
  for (const lines of pages) {
    for (const ln of lines) {
      if (ln.includes('|')) {
        const cells = ln.split('|').map((c) => c.trim());
        sheetRows.push(cells);
      } else if (/\t/.test(ln)) {
        sheetRows.push(ln.split('\t').map((c) => c.trim()));
      } else {
        const cells = ln.split(/\s{2,}/).map((c) => c.trim());
        sheetRows.push(cells.length > 1 ? cells : [ln]);
      }
    }
  }
  if (!sheetRows.length) sheetRows.push(['(no extractable text)']);

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
${sheetRows
  .map((row, r) => {
    const cells = row
      .map((cell, c) => {
        const ref = `${String.fromCharCode(65 + (c % 26))}${r + 1}`;
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(cell)}</t></is></c>`;
      })
      .join('');
    return `    <row r="${r + 1}">${cells}</row>`;
  })
  .join('\n')}
  </sheetData>
</worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const zip = buildZipBytes([
    { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
    { name: '_rels/.rels', data: enc.encode(rootRels) },
    { name: 'xl/workbook.xml', data: enc.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(wbRels) },
    { name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheetXml) },
  ]);
  return { kind: 'file', bytes: zip, filename: `${stripExt('document.pdf')}.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

// ---------------------------------------------------------------
// EXTRA: PDF/A conformance stamp + flatten + grayscale
// ---------------------------------------------------------------
export async function pdfToPdfa(bytes) {
  const { PDFDocument, PDFName, PDFString, PDFRawStream } = await getPdfLib();
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  doc.setProducer('BloodyDocs v2 Studio (PDF/A-1b conformance stamp)');
  doc.setCreator('BloodyDocs v2');
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const xmp = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
   <pdfaid:part>1</pdfaid:part>
   <pdfaid:conformance>B</pdfaid:conformance>
  </rdf:Description>
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
   <xmp:CreateDate>${now}</xmp:CreateDate>
   <xmp:ModifyDate>${now}</xmp:ModifyDate>
   <xmp:CreatorTool>BloodyDocs v2 Studio</xmp:CreatorTool>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  const xmpBytes = new TextEncoder().encode(xmp);
  const xmpStream = PDFRawStream.of(
    doc.context.obj({ Type: 'Metadata', Subtype: 'XML' }),
    xmpBytes
  );
  const metadataRef = doc.context.register(xmpStream);
  doc.catalog.set(PDFName.of('Metadata'), metadataRef);
  // sRGB OutputIntent, required for PDF/A conformance.
  const intent = doc.context.obj({
    Type: 'OutputIntent',
    S: 'GTS_PDFA1',
    OutputConditionIdentifier: PDFString.of('sRGB IEC61966-2.1'),
    Info: PDFString.of('sRGB IEC61966-2.1'),
    RegistryName: PDFString.of('http://www.color.org'),
  });
  const intentRef = doc.context.register(intent);
  doc.catalog.set(PDFName.of('OutputIntents'), doc.context.obj([intentRef]));
  const out = await doc.save({ useObjectStreams: false });
  return { kind: 'pdf', bytes: out, filename: `${stripExt('document.pdf')}-pdfa.pdf` };
}

export async function flattenPdf(bytes) {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  try {
    doc.getForm().flatten();
  } catch {}
  const out = await PDFDocument.create();
  const copied = await out.copyPages(doc, doc.getPageIndices());
  copied.forEach((p) => out.addPage(p));
  const outBytes = await out.save({ useObjectStreams: true });
  return { kind: 'pdf', bytes: outBytes, filename: `${stripExt('document.pdf')}-flattened.pdf` };
}

export async function grayscalePdf(bytes) {
  const pdfjs = await getPdfJs();
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const { PDFDocument } = await getPdfLib();
  const out = await PDFDocument.create();
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = vp.width;
    canvas.height = vp.height;
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let p = 0; p < imgData.data.length; p += 4) {
      const g = 0.299 * imgData.data[p] + 0.587 * imgData.data[p + 1] + 0.114 * imgData.data[p + 2];
      imgData.data[p] = imgData.data[p + 1] = imgData.data[p + 2] = g;
    }
    ctx.putImageData(imgData, 0, 0);
    const png = await out.embedPng(ctx.canvas.toDataURL('image/png'));
    const pg = out.addPage([vp.width, vp.height]);
    pg.drawImage(png, { x: 0, y: 0, width: vp.width, height: vp.height });
  }
  const outBytes = await out.save({ useObjectStreams: true });
  return { kind: 'pdf', bytes: outBytes, filename: `${stripExt('document.pdf')}-grayscale.pdf` };
}

// ---------------------------------------------------------------
// OFFICE -> PDF (Word/PowerPoint/Excel to PDF)
// ---------------------------------------------------------------
async function unzipEntries(bytes) {
  // Minimal ZIP reader (central directory walk, STORE + DEFLATE via DecompressionStream).
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = [];
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid ZIP/Office file');
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  for (let n = 0; n < count; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = dec.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    const localView = new DataView(bytes.buffer, bytes.byteOffset + localOffset);
    const lNameLen = localView.getUint16(26, true);
    const lExtraLen = localView.getUint16(28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const raw = bytes.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) {
      const ds = new DecompressionStream('deflate-raw');
      const stream = new Blob([raw]).stream().pipeThrough(ds);
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    } else throw new Error(`Unsupported ZIP compression method ${method}`);
    entries.push({ name, data });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  const byName = new Map(entries.map((e) => [e.name, e.data]));
  return { entries, byName };
}

function docTextFromXml(xml) {
  const blocks = xml.split(/<\/w:p>/);
  const lines = blocks.map((b) => {
    const texts = [...b.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => xmlDecEsc(m[1]));
    if (texts.length) return texts.join('');
    // Page breaks become paragraph separation markers
    if (/<w:br[^>]*w:type="page"/.test(b)) return '\f';
    return '';
  });
  return lines.join('\n');
}

export async function officeToPdf(bytes, name = 'document.docx') {
  const { byName } = await unzipEntries(bytes);
  const ext = (name.match(/\.([^.]+)$/) || [, 'docx'])[1].toLowerCase();
  let text = '';
  if (ext === 'docx') {
    const doc = byName.get('word/document.xml');
    if (!doc) throw new Error('Missing word/document.xml in DOCX');
    text = docTextFromXml(dec.decode(doc));
  } else if (ext === 'pptx' || ext === 'xlsx') {
    // PowerPoint / Excel: pull any <a:t> or <t> strings in document order.
    const texts = [];
    for (const [k, v] of byName) {
      if (/^ppt\/slides\/slide\d+\.xml$/.test(k) || /^xl\/sharedStrings\.xml$/.test(k)) {
        const s = dec.decode(v);
        texts.push(...[...s.matchAll(/<(a:t|t)[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => xmlDecEsc(m[2])));
      }
    }
    text = texts.join('\n');
  } else {
    text = dec.decode(bytes);
  }
  // Reuse the HTML->PDF renderer via a simple paragraph call: feed text through pdf-lib directly.
  const { PDFDocument, StandardFonts, rgb } = await getPdfLib();
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const pageW = 595.28, pageH = 841.89, margin = 52;
  let page = doc.addPage([pageW, pageH]);
  let y = pageH - margin;
  for (const raw of lines) {
    const wrapped = wrapText(raw, font, 11, pageW - margin * 2);
    for (const line of wrapped) {
      if (y < margin + 20) { page = doc.addPage([pageW, pageH]); y = pageH - margin; }
      page.drawText(line, { x: margin, y, size: 11, font, color: rgb(0.1, 0.1, 0.12) });
      y -= 16;
    }
    y -= 4;
  }
  if (!lines.length) page.drawText('(empty document)', { x: margin, y, size: 11, font });
  const outBytes = await doc.save({ useObjectStreams: true });
  return { kind: 'pdf', bytes: outBytes, filename: `${stripExt(name)}.pdf` };
}

function wrapText(text, font, size, maxWidth) {
  const words = text.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (font.widthOfTextAtSize(test, size) <= maxWidth) cur = test;
    else { if (cur) lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}
