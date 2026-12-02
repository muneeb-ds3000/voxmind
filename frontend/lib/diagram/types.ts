import type { DiagramNodeShape } from '../api/endpoints';

export type ShapeRenderKind = 'parametric' | 'stencil-svg' | 'excali-vec';

export type ShapeColorMode = 'theme-tokens' | 'accent-tinted' | 'brand-fixed';

export type ShapeLabelPlacement = 'inside' | 'below' | 'header' | 'none';

export type DiagramCardKind =
  | 'er-table'
  | 'compartment'
  | 'c4'
  | 'boundary'
  | 'swimlane'
  | 'fragment'
  | 'dfd-gs'
  | 'text'
  | 'image'
  | 'frame'
  | 'freehand'
  | 'custom-svg';

export interface NormalizedPort {
  id: string;
  x: number;
  y: number;
  side: 'top' | 'right' | 'bottom' | 'left';
  role?: 'source' | 'target' | 'both';
}

export interface DiagramShapeDefinition {
  id: string;
  name: string;
  category: string;
  subcategory?: string;
  tags: string;
  source: 'mermaid' | 'drawio' | 'excalidraw';
  defaultWidth: number;
  defaultHeight: number;
  aspectLocked?: boolean;
  resizable: boolean;
  labelPlacement: ShapeLabelPlacement;
  supportsSubtitle?: boolean;
  supportsCompartments?: boolean;
  isContainer?: boolean;
  defaultSubtitle?: string;
  cardKind?: DiagramCardKind;
  renderKind: ShapeRenderKind;
  viewBox?: string;
  svgBody?: string;
  colorMode: ShapeColorMode;
  ports: NormalizedPort[];
  legacyShape: DiagramNodeShape;
  excalidrawHint?: 'rectangle' | 'diamond' | 'ellipse';
}

export interface DiagramPackMeta {
  id: string;
  label: string;
  description: string;
  category: string;
  kind?: 'shape' | 'icon';
  targetCategory?: string;
  defaultEnabled: boolean;
  count: number;
  sizeKb: number;
  file: string;
}

/**
 * Compact tuple serialized in `public/diagram-packs/search-index.json`:
 * [id, name, packId, category, subcategory, tags, kindChar]
 */
export type SearchIndexTuple = [
  string,
  string,
  string,
  string,
  string,
  string,
  ('s' | 'i')?,
];

export interface ShapeSearchHit {
  id: string;
  name: string;
  packId: string | 'core';
  kind?: 'shape' | 'icon';
  category: string;
  subcategory: string;
  tags: string;
}
