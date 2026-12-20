import type { DiagramCanvasBackground, DiagramStudioState } from '@/lib/api/endpoints';
import { sanitizeSvgMarkup } from './svgSanitize';

export interface VoxDiagramFileV1 {
  format: 'voxmind-diagram';
  version: 1;
  exported_at: string;
  title: string;
  diagram_type: string;
  state: DiagramStudioState;
}

export interface ParsedVoxDiagramFile {
  title: string;
  diagram_type: string;
  state: DiagramStudioState;
}

export function diagramFileSlug(title: string): string {
  const clean = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'diagram';
}

export function serializeVoxDiagramFile(
  title: string,
  diagramType: string,
  state: DiagramStudioState,
): string {
  const cleanTitle = title.trim() || state.title?.trim() || 'Untitled Diagram';
  const payload: VoxDiagramFileV1 = {
    format: 'voxmind-diagram',
    version: 1,
    exported_at: new Date().toISOString(),
    title: cleanTitle,
    diagram_type: diagramType || state.diagram_type || 'architecture',
    state: {
      ...state,
      title: cleanTitle,
      diagram_type: diagramType || state.diagram_type || 'architecture',
    },
  };
  return JSON.stringify(payload, null, 2);
}

export function downloadVoxDiagramFile(
  title: string,
  diagramType: string,
  state: DiagramStudioState,
): string {
  const json = serializeVoxDiagramFile(title, diagramType, state);
  const filename = `${diagramFileSlug(title)}.voxdiagram`;
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
  return filename;
}

function normalizeBackground(rawBg: unknown): DiagramCanvasBackground | undefined {
  if (!rawBg || typeof rawBg !== 'object' || Array.isArray(rawBg)) {
    return undefined;
  }
  const obj = rawBg as Record<string, unknown>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : true;
  const mode: 'grid' | 'solid' = obj.mode === 'solid' ? 'solid' : 'grid';
  const rawColor = typeof obj.color === 'string' ? obj.color.trim() : '';
  const color = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(rawColor) ? rawColor : undefined;
  return color ? { enabled, mode, color } : { enabled, mode };
}

function normalizeState(raw: Record<string, unknown>, fallbackTitle: string): DiagramStudioState {
  const flowObj =
    raw.flow && typeof raw.flow === 'object'
      ? (raw.flow as Record<string, unknown>)
      : {};
  const wbObj =
    raw.whiteboard && typeof raw.whiteboard === 'object'
      ? (raw.whiteboard as Record<string, unknown>)
      : {};
  const rawDir = flowObj.direction;
  const direction: 'TB' | 'LR' = rawDir === 'LR' ? 'LR' : 'TB';
  const background = normalizeBackground(flowObj.background);

  const rawNodes = Array.isArray(flowObj.nodes) ? flowObj.nodes : [];
  const sanitizedNodes = rawNodes.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return entry;
    }
    const nodeObj = entry as Record<string, unknown>;
    if (typeof nodeObj.custom_svg === 'string') {
      const cleaned = sanitizeSvgMarkup(nodeObj.custom_svg);
      return { ...nodeObj, custom_svg: cleaned || null };
    }
    return entry;
  });

  return {
    active_engine: raw.active_engine === 'whiteboard' ? 'whiteboard' : 'flow',
    diagram_type:
      typeof raw.diagram_type === 'string' && raw.diagram_type.trim()
        ? raw.diagram_type.trim()
        : 'architecture',
    title:
      typeof raw.title === 'string' && raw.title.trim()
        ? raw.title.trim()
        : fallbackTitle,
    flow: {
      nodes: sanitizedNodes,
      edges: Array.isArray(flowObj.edges) ? flowObj.edges : [],
      direction,
      ...(background ? { background } : {}),
    },
    whiteboard: {
      elements: Array.isArray(wbObj.elements) ? wbObj.elements : [],
      app_state:
        wbObj.app_state && typeof wbObj.app_state === 'object'
          ? (wbObj.app_state as Record<string, unknown>)
          : {},
    },
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    ai_generated: Boolean(raw.ai_generated),
  };
}

export function parseVoxDiagramFile(
  rawText: string,
  fallbackFilename = 'Imported Diagram',
): ParsedVoxDiagramFile {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new Error('The selected diagram file is empty.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('Invalid .voxdiagram file (malformed JSON).');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid .voxdiagram file format.');
  }

  const obj = parsed as Record<string, unknown>;
  const stem = fallbackFilename.replace(/\.(voxdiagram|json)$/i, '').trim() || 'Imported Diagram';

  // V1 Envelope: { format: 'voxmind-diagram', version: 1, state: { ... } }
  if (obj.format === 'voxmind-diagram' && obj.state && typeof obj.state === 'object') {
    const title =
      typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : stem;
    const state = normalizeState(obj.state as Record<string, unknown>, title);
    const diagram_type =
      typeof obj.diagram_type === 'string' && obj.diagram_type.trim()
        ? obj.diagram_type.trim()
        : state.diagram_type;
    return { title, diagram_type, state };
  }

  // Fallback: Raw DiagramStudioState JSON
  if (obj.flow && typeof obj.flow === 'object') {
    const state = normalizeState(obj, stem);
    return {
      title: state.title || stem,
      diagram_type: state.diagram_type,
      state,
    };
  }

  throw new Error('Unrecognized diagram file structure — expected a .voxdiagram export.');
}
