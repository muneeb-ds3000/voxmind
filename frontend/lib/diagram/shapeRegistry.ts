'use client';

import { useSyncExternalStore } from 'react';

import {
  CANVAS_TOOL_SHAPE_MAP,
  CORE_SHAPE_MAP,
  CORE_SHAPES,
  RETIRED_SHAPE_ALIASES,
} from './coreShapes';
import type {
  DiagramPackMeta,
  DiagramShapeDefinition,
  SearchIndexTuple,
  ShapeSearchHit,
} from './types';

const ENABLED_PACKS_KEY = 'voxmind.diagram.packs.v4';

export const DEFAULT_ENABLED_PACK_IDS = [
  'aws',
  'azure',
  'gcp-cloud',
  'devops-data',
  'networking',
  'ui-icons',
] as const;

const loadedShapes = new Map<string, DiagramShapeDefinition>();
const loadedPacks = new Set<string>();
const inFlightPacks = new Map<string, Promise<DiagramShapeDefinition[]>>();
let manifestCache: DiagramPackMeta[] | null = null;
let manifestPromise: Promise<DiagramPackMeta[]> | null = null;
let searchIndexCache: SearchIndexTuple[] | null = null;
let searchIndexPromise: Promise<SearchIndexTuple[]> | null = null;
let idToPackMap: Map<string, string> | null = null;

let version = 0;
const listeners = new Set<() => void>();

function notify() {
  version += 1;
  for (const cb of listeners) cb();
}

export function subscribeShapeRegistry(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getShapeRegistryVersion(): number {
  return version;
}

export function useShapeRegistryVersion(): number {
  return useSyncExternalStore(
    subscribeShapeRegistry,
    getShapeRegistryVersion,
    () => 0,
  );
}

/** Resolve retired custom shape IDs onto canonical Shape or compiled Icon IDs. */
export function resolveShapeId(shapeId?: string | null): string | undefined {
  if (!shapeId) return undefined;
  return RETIRED_SHAPE_ALIASES[shapeId] ?? shapeId;
}

export async function loadManifest(): Promise<DiagramPackMeta[]> {
  if (manifestCache) return manifestCache;
  if (manifestPromise) return manifestPromise;
  manifestPromise = fetch('/diagram-packs/manifest.json')
    .then(async (res) => {
      if (!res.ok) return [];
      const data = (await res.json()) as DiagramPackMeta[];
      manifestCache = Array.isArray(data) ? data : [];
      notify();
      return manifestCache;
    })
    .catch(() => {
      manifestPromise = null;
      return [];
    });
  return manifestPromise;
}

export async function loadSearchIndex(): Promise<SearchIndexTuple[]> {
  if (searchIndexCache) return searchIndexCache;
  if (searchIndexPromise) return searchIndexPromise;
  searchIndexPromise = fetch('/diagram-packs/search-index.json')
    .then(async (res) => {
      if (!res.ok) return [];
      const data = (await res.json()) as SearchIndexTuple[];
      searchIndexCache = Array.isArray(data) ? data : [];
      idToPackMap = new Map(
        searchIndexCache.map((row) => [row[0], row[2]]),
      );
      notify();
      return searchIndexCache;
    })
    .catch(() => {
      searchIndexPromise = null;
      return [];
    });
  return searchIndexPromise;
}

const packShapeIds = new Map<string, string[]>();

export async function loadShapePack(
  packId: string,
): Promise<DiagramShapeDefinition[]> {
  if (loadedPacks.has(packId)) {
    const ids = packShapeIds.get(packId) ?? [];
    return ids
      .map((id) => loadedShapes.get(id))
      .filter((s): s is DiagramShapeDefinition => Boolean(s));
  }
  const existing = inFlightPacks.get(packId);
  if (existing) return existing;

  const task = fetch(`/diagram-packs/packs/${encodeURIComponent(packId)}.json`)
    .then(async (res) => {
      if (!res.ok) return [];
      const dict = (await res.json()) as Record<string, DiagramShapeDefinition>;
      const ids: string[] = [];
      const list: DiagramShapeDefinition[] = [];
      for (const [id, def] of Object.entries(dict)) {
        if (!def || typeof def !== 'object') continue;
        loadedShapes.set(id, def);
        ids.push(id);
        list.push(def);
      }
      packShapeIds.set(packId, ids);
      loadedPacks.add(packId);
      inFlightPacks.delete(packId);
      notify();
      return list;
    })
    .catch(() => {
      inFlightPacks.delete(packId);
      return [];
    });

  inFlightPacks.set(packId, task);
  return task;
}

export function getPackShapeList(packId: string): DiagramShapeDefinition[] {
  const ids = packShapeIds.get(packId);
  if (!ids) return [];
  return ids
    .map((id) => loadedShapes.get(id))
    .filter((s): s is DiagramShapeDefinition => Boolean(s));
}

export function getLoadedPackShapes(packId: string): DiagramShapeDefinition[] {
  return getPackShapeList(packId);
}

export function isPackLoaded(packId: string): boolean {
  return loadedPacks.has(packId);
}

export function getShapeDefinition(
  shapeId?: string | null,
): DiagramShapeDefinition | undefined {
  const resolved = resolveShapeId(shapeId);
  if (!resolved) return undefined;
  return (
    CORE_SHAPE_MAP.get(resolved) ??
    CANVAS_TOOL_SHAPE_MAP.get(resolved) ??
    loadedShapes.get(resolved)
  );
}

export async function ensureShapeLoaded(
  shapeId?: string | null,
): Promise<DiagramShapeDefinition | undefined> {
  const resolved = resolveShapeId(shapeId);
  if (!resolved) return undefined;
  const direct =
    CORE_SHAPE_MAP.get(resolved) ??
    CANVAS_TOOL_SHAPE_MAP.get(resolved) ??
    loadedShapes.get(resolved);
  if (direct) return direct;

  await loadSearchIndex();
  const packId = idToPackMap?.get(resolved);
  if (!packId) return undefined;
  await loadShapePack(packId);
  return loadedShapes.get(resolved);
}

/** Filter items inside an expanded sidebar group by inline query and optional subcategory. */
export function filterShapesLocally(
  shapes: DiagramShapeDefinition[],
  query: string,
  subcategory?: string,
): DiagramShapeDefinition[] {
  const sub = subcategory && subcategory !== 'ALL' ? subcategory : '';
  const q = query.trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  if (!sub && tokens.length === 0) return shapes;

  return shapes.filter((s) => {
    if (sub && (s.subcategory || s.category) !== sub) return false;
    if (tokens.length === 0) return true;
    const hay = `${s.name} ${s.category} ${s.subcategory || ''} ${s.tags} ${s.id}`.toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
}

/**
 * Search across diagram Shapes (core 10 categories) and/or Icons (8 compiled packs).
 */
export function searchAllShapes(
  query: string,
  options?: {
    limit?: number;
    kind?: 'all' | 'shape' | 'icon';
    enabledPackIds?: Set<string>;
    includeUnloadedPacks?: boolean;
  },
): ShapeSearchHit[] {
  const q = query.trim().toLowerCase();
  const limit = options?.limit ?? 80;
  const kind = options?.kind ?? 'all';
  const includeUnloaded = options?.includeUnloadedPacks ?? true;
  const enabledSet = options?.enabledPackIds;

  if (!q) {
    if (kind === 'icon') return [];
    return CORE_SHAPES.slice(0, limit).map((s) => ({
      id: s.id,
      name: s.name,
      packId: 'core',
      kind: 'shape',
      category: s.category,
      subcategory: s.subcategory ?? '',
      tags: s.tags,
    }));
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  const scored: Array<{ score: number; hit: ShapeSearchHit }> = [];

  const matchesTokens = (haystack: string) =>
    tokens.every((tok) => haystack.includes(tok));

  const scoreItem = (
    nameLower: string,
    idLower: string,
    catLower: string,
    tagsLower: string,
    isShape: boolean,
  ): number => {
    const haystack = `${nameLower} ${idLower} ${catLower} ${tagsLower}`;
    if (!matchesTokens(haystack)) return -1;
    let score = isShape ? 45 : 10;
    if (nameLower === q) score += 100;
    else if (nameLower.startsWith(q)) score += 60;
    else if (nameLower.includes(q)) score += 35;
    if (tagsLower.includes(q)) score += 20;
    return score;
  };

  if (kind === 'all' || kind === 'shape') {
    for (const s of CORE_SHAPES) {
      const sc = scoreItem(
        s.name.toLowerCase(),
        s.id.toLowerCase(),
        `${s.category} ${s.subcategory || ''}`.toLowerCase(),
        s.tags.toLowerCase(),
        true,
      );
      if (sc >= 0) {
        scored.push({
          score: sc,
          hit: {
            id: s.id,
            name: s.name,
            packId: 'core',
            kind: 'shape',
            category: s.category,
            subcategory: s.subcategory ?? '',
            tags: s.tags,
          },
        });
      }
    }
  }

  if (searchIndexCache) {
    const manifestKindByPack = manifestCache
      ? new Map(manifestCache.map((m) => [m.id, m.kind === 'shape' ? 'shape' : 'icon']))
      : null;

    for (const [id, name, packId, category, subcategory, tags, kindChar] of searchIndexCache) {
      const rowKind: 'shape' | 'icon' =
        kindChar === 's'
          ? 'shape'
          : kindChar === 'i'
            ? 'icon'
            : (manifestKindByPack?.get(packId) as 'shape' | 'icon' | undefined) ?? 'icon';

      if (kind !== 'all' && rowKind !== kind) continue;
      if (rowKind === 'icon' && !includeUnloaded && enabledSet && !enabledSet.has(packId)) {
        continue;
      }
      const sc = scoreItem(
        name.toLowerCase(),
        id.toLowerCase(),
        `${category} ${subcategory}`.toLowerCase(),
        tags.toLowerCase(),
        rowKind === 'shape',
      );
      if (sc >= 0) {
        scored.push({
          score: sc,
          hit: { id, name, packId, kind: rowKind, category, subcategory, tags },
        });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score || a.hit.name.localeCompare(b.hit.name));
  return scored.slice(0, limit).map((item) => item.hit);
}

export function readEnabledPackIds(): string[] {
  if (typeof window === 'undefined') return [...DEFAULT_ENABLED_PACK_IDS];
  try {
    const raw = window.localStorage.getItem(ENABLED_PACKS_KEY);
    if (!raw) return [...DEFAULT_ENABLED_PACK_IDS];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string')) {
      return parsed;
    }
  } catch {
    /* ignore storage errors */
  }
  return [...DEFAULT_ENABLED_PACK_IDS];
}

export function writeEnabledPackIds(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ENABLED_PACKS_KEY, JSON.stringify(ids));
  } catch {
    /* ignore storage errors */
  }
}
