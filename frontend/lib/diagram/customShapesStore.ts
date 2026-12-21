'use client';

import { useSyncExternalStore } from 'react';

import { CARDINAL_PORTS } from './shapeCatalogCore';
import { sanitizeSvgMarkup } from './svgSanitize';
import type { DiagramShapeDefinition } from './types';

export interface CustomInkShape {
  id: string;
  name: string;
  svgBody: string;
  viewBox: string;
  defaultWidth: number;
  defaultHeight: number;
  createdAt: string;
}

const CUSTOM_SHAPES_KEY = 'voxmind.diagram.customShapes.v1';
const EMPTY_LIST: CustomInkShape[] = [];

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedList: CustomInkShape[] = EMPTY_LIST;

function notify() {
  cachedRaw = undefined;
  for (const cb of listeners) cb();
}

export function readCustomShapes(): CustomInkShape[] {
  if (typeof window === 'undefined') return EMPTY_LIST;
  try {
    const raw = window.localStorage.getItem(CUSTOM_SHAPES_KEY);
    if (raw === cachedRaw) return cachedList;
    cachedRaw = raw;
    if (!raw) {
      cachedList = EMPTY_LIST;
      return EMPTY_LIST;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedList = EMPTY_LIST;
      return EMPTY_LIST;
    }
    cachedList = parsed
      .filter(
        (item): item is CustomInkShape =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          typeof item.svgBody === 'string' &&
          typeof item.viewBox === 'string',
      )
      .map((item) => ({
        ...item,
        svgBody: sanitizeSvgMarkup(item.svgBody),
      }));
    return cachedList;
  } catch {
    return EMPTY_LIST;
  }
}

function writeCustomShapes(list: CustomInkShape[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CUSTOM_SHAPES_KEY, JSON.stringify(list));
  } catch {
    /* ignore quota errors */
  }
  notify();
}

export function saveCustomShape(input: {
  name: string;
  svgBody: string;
  viewBox: string;
  defaultWidth?: number;
  defaultHeight?: number;
}): CustomInkShape {
  const existing = readCustomShapes();
  const id = `custom.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 5)}`;
  const item: CustomInkShape = {
    id,
    name: input.name.trim() || 'Custom Shape',
    svgBody: sanitizeSvgMarkup(input.svgBody),
    viewBox: input.viewBox || '0 0 120 100',
    defaultWidth: Math.max(48, Math.round(input.defaultWidth ?? 148)),
    defaultHeight: Math.max(40, Math.round(input.defaultHeight ?? 116)),
    createdAt: new Date().toISOString(),
  };
  writeCustomShapes([item, ...existing].slice(0, 60));
  return item;
}

export function deleteCustomShape(id: string) {
  const existing = readCustomShapes();
  writeCustomShapes(existing.filter((item) => item.id !== id));
}

export function getCustomShape(id?: string | null): CustomInkShape | undefined {
  if (!id || !id.startsWith('custom.')) return undefined;
  return readCustomShapes().find((item) => item.id === id);
}

export function customShapeToDefinition(c: CustomInkShape): DiagramShapeDefinition {
  return {
    id: c.id,
    name: c.name,
    category: 'My Custom Shapes',
    subcategory: 'Ink Sketches',
    tags: `custom ink sketch ${c.name.toLowerCase()}`,
    source: 'drawio',
    defaultWidth: c.defaultWidth,
    defaultHeight: c.defaultHeight,
    resizable: true,
    labelPlacement: 'below',
    cardKind: 'custom-svg',
    renderKind: 'stencil-svg',
    viewBox: c.viewBox,
    svgBody: c.svgBody,
    colorMode: 'theme-tokens',
    ports: CARDINAL_PORTS,
    legacyShape: 'process',
  };
}

export function subscribeCustomShapes(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useCustomShapes(): CustomInkShape[] {
  return useSyncExternalStore(
    subscribeCustomShapes,
    readCustomShapes,
    () => EMPTY_LIST,
  );
}
