/**
 * Custom Reusable Workflow Pipelines (inspired by iLovePDF Workflows, 100% local).
 * Saves custom recipes in localStorage and runs multi-step chains in RAM.
 */

const STORAGE_KEY = 'bloodydocs-custom-workflows-v2';

export const WORKFLOW_STEP_CATALOG = [
  { op: 'merge', label: 'Merge Input PDFs', defaultOptions: { filename: 'workflow-output.pdf' } },
  { op: 'repair', label: 'Repair & Rebuild Xref', defaultOptions: {} },
  { op: 'rotate', label: 'Rotate Pages', defaultOptions: { angle: 90, range: '' } },
  { op: 'crop', label: 'Trim Margins (Crop)', defaultOptions: { top: 24, right: 24, bottom: 24, left: 24, range: '' } },
  { op: 'nup', label: 'N-Up Layout (2-up)', defaultOptions: { layout: '2up', pageSize: 'a4', drawBorders: true } },
  { op: 'page-numbers', label: 'Add Page Numbers', defaultOptions: { position: 'bottom-center', format: 'page-of', startAt: 1, size: 11 } },
  { op: 'watermark', label: 'Stamp Watermark', defaultOptions: { mode: 'text', text: 'CONFIDENTIAL', angle: 45, opacity: 0.2, size: 42, color: '#f43f5e', tiled: false } },
  { op: 'compress', label: 'Compress Streams', defaultOptions: { level: 'balanced', stripMetadata: true } },
  { op: 'sanitize', label: 'Sanitize & Flatten', defaultOptions: {} },
];

export const BUILTIN_WORKFLOWS = [
  {
    id: 'preset-client-delivery',
    name: 'Client Delivery Pack',
    description: 'Merge PDFs -> Stamp Page Numbers -> Add CONFIDENTIAL Watermark -> Compress & Sanitize.',
    builtin: true,
    steps: [
      { op: 'merge', options: { filename: 'client-delivery-pack.pdf' } },
      { op: 'page-numbers', options: { position: 'bottom-right', format: 'page-of', startAt: 1, size: 10 } },
      { op: 'watermark', options: { mode: 'text', text: 'CONFIDENTIAL', angle: 45, opacity: 0.16, size: 44, color: '#f43f5e', tiled: false } },
      { op: 'compress', options: { level: 'balanced', stripMetadata: true } },
      { op: 'sanitize', options: {} },
    ],
  },
  {
    id: 'preset-clean-share',
    name: 'Privacy Clean & Shrink',
    description: 'Repair structure -> Strip hidden metadata & flatten forms -> Compress for fast email sharing.',
    builtin: true,
    steps: [
      { op: 'repair', options: {} },
      { op: 'sanitize', options: {} },
      { op: 'compress', options: { level: 'maximum', stripMetadata: true } },
    ],
  },
  {
    id: 'preset-print-handout',
    name: 'Compact Study Handout',
    description: 'Merge lecture PDFs -> Trim margins -> Impose 2-up per sheet -> Number pages.',
    builtin: true,
    steps: [
      { op: 'merge', options: { filename: 'study-handout.pdf' } },
      { op: 'crop', options: { top: 20, right: 20, bottom: 20, left: 20, range: '' } },
      { op: 'nup', options: { layout: '2up', pageSize: 'a4', drawBorders: true } },
      { op: 'page-numbers', options: { position: 'bottom-center', format: 'slash', startAt: 1, size: 10 } },
    ],
  },
  {
    id: 'preset-draft-review',
    name: 'Draft Review Stamp',
    description: 'Stamp diagonal DRAFT across every page and add footer page numbers.',
    builtin: true,
    steps: [
      { op: 'watermark', options: { mode: 'text', text: 'DRAFT — INTERNAL REVIEW', angle: 40, opacity: 0.2, size: 34, color: '#64748b', tiled: false } },
      { op: 'page-numbers', options: { position: 'bottom-center', format: 'page-of', startAt: 1, size: 10 } },
    ],
  },
];

export function loadCustomWorkflows() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomWorkflow(workflow) {
  const list = loadCustomWorkflows().filter((w) => w.id !== workflow.id);
  list.unshift({ ...workflow, builtin: false });
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  return list;
}

export function deleteCustomWorkflow(id) {
  const list = loadCustomWorkflows().filter((w) => w.id !== id);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  return list;
}

export function getAllWorkflows() {
  return [...BUILTIN_WORKFLOWS, ...loadCustomWorkflows()];
}

/**
 * Executes a multi-step workflow sequentially in RAM, reporting step progress via callback.
 */
export async function runWorkflowPipeline(workflow, inputFiles, runOperation, onStepProgress) {
  let currentFiles = [...inputFiles];
  let lastResult = null;
  let totalMs = 0;

  for (let i = 0; i < workflow.steps.length; i++) {
    const step = workflow.steps[i];
    // Skip merge gracefully if only 1 PDF was supplied
    if (step.op === 'merge' && currentFiles.length === 1) {
      onStepProgress?.(i, 'done', 0);
      continue;
    }
    onStepProgress?.(i, 'running', 0);
    const res = await runOperation(step.op, {
      files: currentFiles,
      options: step.options || {},
    });
    totalMs += res.telemetry?.durationMs || 0;
    onStepProgress?.(i, 'done', res.telemetry?.durationMs || 0);
    lastResult = res;

    if (res.kind === 'pdf' && res.bytes) {
      currentFiles = [
        {
          id: `wf-step-${i}`,
          name: res.filename || 'workflow-step.pdf',
          type: 'application/pdf',
          size: res.bytes.byteLength,
          bytes: res.bytes,
        },
      ];
    }
  }

  if (!lastResult) {
    throw new Error('Workflow had no executable steps for the provided files.');
  }

  return {
    ...lastResult,
    filename: `${workflow.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`,
    telemetry: {
      ...(lastResult.telemetry || {}),
      op: `workflow:${workflow.name}`,
      durationMs: Number(totalMs.toFixed(1)),
      inputBytes: inputFiles.reduce((s, f) => s + (f.bytes?.byteLength || 0), 0),
      outputBytes: lastResult.bytes?.byteLength || 0,
    },
  };
}
