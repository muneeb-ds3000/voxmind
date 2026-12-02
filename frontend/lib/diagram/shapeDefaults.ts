import type { DiagramShapeDefinition } from './types';

const STRUCTURED_CARD_KINDS = new Set<string>([
  'er-table',
  'compartment',
  'c4',
  'boundary',
  'swimlane',
  'fragment',
  'dfd-gs',
]);

/**
 * Determine clean initial text when dropping a shape onto the canvas:
 * - Structured cards (`er-table`, `compartment`, `c4`, `boundary`, `swimlane`,
 *   `fragment`, `dfd-gs`) and external-caption vendor icons keep a clean title.
 * - Geometric shapes, block arrows, directional lines, flowchart/BPMN/UML
 *   symbols drop with empty text (`''`) so catalog names never overflow small
 *   interiors — users double-click (or press Enter/F2) to type inside any shape.
 */
export function defaultInitialLabelForShape(def: DiagramShapeDefinition): string {
  if (def.cardKind && STRUCTURED_CARD_KINDS.has(def.cardKind)) {
    return def.name.replace(/\s*\([^)]*\)$/, '');
  }
  if (def.renderKind !== 'parametric' && def.labelPlacement === 'below') {
    return def.name.replace(/\s*\([^)]*\)$/, '');
  }
  return '';
}

/**
 * Compute an auto-fitted font size (`9..13` px) for built-in centered text
 * inside geometric shapes so text wraps and stays clear of shape walls.
 */
export function computeAutoInsideFontSize(
  label: string,
  width: number,
  height: number,
  shapeId: string,
): number {
  const len = label.trim().length;
  if (len === 0) return 12.5;

  const isNarrowInterior =
    shapeId.includes('star') ||
    shapeId.includes('triangle') ||
    shapeId.includes('decision') ||
    shapeId.includes('gateway') ||
    shapeId === 'arrow.block_up' ||
    shapeId === 'arrow.block_down';

  const usableW = Math.max(24, width * (isNarrowInterior ? 0.52 : 0.78));
  const usableH = Math.max(20, height * (isNarrowInterior ? 0.5 : 0.72));

  // Rough glyph aspect heuristic for proportional sans font
  const targetLines = Math.max(1, Math.min(4, Math.ceil((len * 7) / usableW)));
  const maxByHeight = usableH / (targetLines * 1.32);
  const charsPerLine = Math.max(4, Math.ceil(len / targetLines));
  const maxByWidth = usableW / (charsPerLine * 0.56);

  const fitted = Math.min(13, maxByHeight, maxByWidth);
  return Math.max(9, Math.round(fitted * 10) / 10);
}
