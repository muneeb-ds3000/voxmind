'use client';

import {
  BookmarkPlus,
  Check,
  Copy,
  Eraser,
  Loader2,
  PenTool,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { ShapeThumbnail } from '@/components/files/diagram/ShapeThumbnail';
import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import { diagramsApi, studyApi } from '@/lib/api/endpoints';
import { saveCustomShape } from '@/lib/diagram/customShapesStore';
import { sanitizeSvgMarkup } from '@/lib/diagram/svgSanitize';
import {
  type InkPoint,
  type InkStroke,
  pointsToSmoothSvgPath,
  recognizeInkSketch,
} from '@/lib/diagram/inkRecognizer';
import {
  ensureShapeLoaded,
  getShapeDefinition,
  loadShapePack,
  searchAllShapes,
  useShapeRegistryVersion,
} from '@/lib/diagram/shapeRegistry';
import { cn } from '@/lib/utils/cn';

const PAD_WIDTH = 520;
const PAD_HEIGHT = 280;

export const PEN_CIRCLE_CURSOR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='5.5' fill='none' stroke='%233b82f6' stroke-width='1.5'/%3E%3Ccircle cx='8' cy='8' r='1.5' fill='%233b82f6'/%3E%3C/svg%3E") 8 8, crosshair`;

export const ERASER_CIRCLE_CURSOR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 20 20'%3E%3Ccircle cx='10' cy='10' r='7.5' fill='rgba(148,163,184,0.18)' stroke='%2394a3b8' stroke-width='1.6'/%3E%3C/svg%3E") 10 10, cell`;

export type InkSelectedCandidate =
  | {
      kind: 'beautified' | 'synthetic' | 'smoothRaw';
      key: string;
      label: string;
      svgBody: string;
      viewBox: string;
      width: number;
      height: number;
      subtitleHint: string;
    }
  | {
      kind: 'library';
      key: string;
      shapeId: string;
      label: string;
      subtitleHint: string;
    };

export interface InkInsertCustomPayload {
  name: string;
  svgBody: string;
  viewBox: string;
  width: number;
  height: number;
  shapeId?: string;
}

interface InkToShapeModalProps {
  isOpen: boolean;
  onClose: () => void;
  fileId?: number | null;
  canGenerate: boolean;
  isDark: boolean;
  onInsertMatchedShape: (shapeId: string, customLabel?: string) => void;
  onInsertCustomSvg: (payload: InkInsertCustomPayload) => void;
  onCopyPayload: (payload: {
    mode: 'library' | 'custom';
    label: string;
    shapeId?: string;
    svgBody?: string;
    viewBox?: string;
    width?: number;
    height?: number;
  }) => void;
}

function distToSegment(p: InkPoint, a: InkPoint, b: InkPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function pointNearStroke(pt: InkPoint, stroke: InkStroke, threshold = 18): boolean {
  if (stroke.length === 0) return false;
  if (stroke.length === 1) {
    return Math.hypot(pt.x - stroke[0].x, pt.y - stroke[0].y) <= threshold;
  }
  for (let i = 1; i < stroke.length; i++) {
    if (distToSegment(pt, stroke[i - 1], stroke[i]) <= threshold) {
      return true;
    }
  }
  return false;
}

function segmentHitsStroke(a: InkPoint, b: InkPoint, stroke: InkStroke, threshold = 18): boolean {
  const sweepDist = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.max(1, Math.min(12, Math.ceil(sweepDist / 10)));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const probe = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    if (pointNearStroke(probe, stroke, threshold)) return true;
  }
  return false;
}

function renderStrokesToWhitePngBase64(strokes: InkStroke[]): string {
  const canvas = document.createElement('canvas');
  canvas.width = PAD_WIDTH;
  canvas.height = PAD_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, PAD_WIDTH, PAD_HEIGHT);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const stroke of strokes) {
    if (stroke.length === 0) continue;
    ctx.beginPath();
    ctx.moveTo(stroke[0].x, stroke[0].y);
    if (stroke.length === 1) {
      ctx.lineTo(stroke[0].x + 0.5, stroke[0].y);
    } else {
      for (let i = 1; i < stroke.length - 1; i++) {
        const mx = (stroke[i].x + stroke[i + 1].x) / 2;
        const my = (stroke[i].y + stroke[i + 1].y) / 2;
        ctx.quadraticCurveTo(stroke[i].x, stroke[i].y, mx, my);
      }
      const last = stroke[stroke.length - 1];
      ctx.lineTo(last.x, last.y);
    }
    ctx.stroke();
  }

  return canvas.toDataURL('image/png');
}

export function InkToShapeModal({
  isOpen,
  onClose,
  fileId,
  canGenerate,
  isDark,
  onInsertMatchedShape,
  onInsertCustomSvg,
  onCopyPayload,
}: InkToShapeModalProps) {
  useShapeRegistryVersion();
  const svgPadRef = useRef<SVGSVGElement>(null);

  const [strokes, setStrokes] = useState<InkStroke[]>([]);
  const [activeStroke, setActiveStroke] = useState<InkStroke | null>(null);
  const [padMode, setPadMode] = useState<'write' | 'erase'>('write');
  const [erasingActive, setErasingActive] = useState(false);
  const [markedEraseIndices, setMarkedEraseIndices] = useState<Set<number>>(() => new Set());
  const markedEraseRef = useRef<Set<number>>(new Set());
  const lastEraserPtRef = useRef<InkPoint | null>(null);
  const [eraserTrail, setEraserTrail] = useState<Array<{ x: number; y: number; t: number }>>([]);
  const [userPickedKey, setUserPickedKey] = useState<string | null>(null);
  const [customNameOverride, setCustomNameOverride] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<{
    guessedName: string;
    matchedIds: string[];
    reconstructedSvg?: string | null;
  } | null>(null);

  // Decay Excalidraw-style eraser tail smoothly over 220ms
  useEffect(() => {
    if (eraserTrail.length === 0) return;
    const raf = window.requestAnimationFrame(() => {
      const now = performance.now();
      setEraserTrail((prev) => prev.filter((pt) => now - pt.t < 220));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [eraserTrail]);

  const allStrokes = useMemo(
    () => (activeStroke ? [...strokes, activeStroke] : strokes),
    [activeStroke, strokes],
  );

  const recognition = useMemo(() => recognizeInkSketch(strokes), [strokes]);

  const candidates = useMemo<InkSelectedCandidate[]>(() => {
    if (strokes.length === 0) return [];
    const list: InkSelectedCandidate[] = [];
    const libraryCandidates: InkSelectedCandidate[] = [];
    const seenIds = new Set<string>();

    if (aiResult) {
      for (const sid of aiResult.matchedIds) {
        if (seenIds.has(sid)) continue;
        const def = getShapeDefinition(sid);
        if (!def) continue;
        seenIds.add(sid);
        libraryCandidates.push({
          kind: 'library',
          key: `lib:${sid}`,
          shapeId: sid,
          label: def.name.replace(/\s*\([^)]*\)$/, ''),
          subtitleHint: `AI Match · ${aiResult.guessedName}`,
        });
      }
    }

    for (const m of recognition.matches) {
      if (seenIds.has(m.shapeId)) continue;
      const def = getShapeDefinition(m.shapeId);
      if (!def) continue;
      seenIds.add(m.shapeId);
      libraryCandidates.push({
        kind: 'library',
        key: `lib:${m.shapeId}`,
        shapeId: m.shapeId,
        label: def.name.replace(/\s*\([^)]*\)$/, ''),
        subtitleHint: `${Math.round(m.confidence * 100)}% · ${m.reason}`,
      });
    }

    const strongLibraryMatch =
      Boolean(aiResult && libraryCandidates.length > 0) ||
      (recognition.matches[0]?.confidence ?? 0) >= 0.72;

    if (strongLibraryMatch) {
      list.push(...libraryCandidates);
    }

    if (aiResult?.reconstructedSvg) {
      list.push({
        kind: 'synthetic',
        key: 'ai:vector',
        label: aiResult.guessedName || 'AI Clean Vector',
        svgBody: aiResult.reconstructedSvg,
        viewBox: '0 0 100 100',
        width: 140,
        height: 112,
        subtitleHint: 'AI Clean Vector Redraw',
      });
    }

    for (const syn of recognition.syntheticVariants) {
      list.push({
        kind: 'synthetic',
        key: syn.key,
        label: syn.label,
        svgBody: syn.svgBody,
        viewBox: syn.viewBox,
        width: syn.width,
        height: syn.height,
        subtitleHint: syn.subtitleHint,
      });
    }

    if (recognition.beautified.svgBody) {
      list.push({
        kind: 'beautified',
        key: 'beautified',
        label: recognition.beautified.primitiveSummary || 'Straightened Shape',
        svgBody: recognition.beautified.svgBody,
        viewBox: recognition.beautified.viewBox,
        width: recognition.beautified.width,
        height: recognition.beautified.height,
        subtitleHint: 'Crisp Auto-Straightened Vector',
      });
    }

    if (!strongLibraryMatch) {
      list.push(...libraryCandidates);
    }

    if (recognition.smoothRaw.svgBody) {
      list.push({
        kind: 'smoothRaw',
        key: 'smoothRaw',
        label: 'Exact Ink Vector',
        svgBody: recognition.smoothRaw.svgBody,
        viewBox: recognition.smoothRaw.viewBox,
        width: recognition.smoothRaw.width,
        height: recognition.smoothRaw.height,
        subtitleHint: 'Keep exact hand-drawn curves',
      });
    }

    return list;
  }, [aiResult, recognition, strokes.length]);

  const recommendedKey = useMemo(() => {
    if (strokes.length === 0) return 'beautified';
    if (aiResult && aiResult.matchedIds.length > 0) {
      const firstLoaded = aiResult.matchedIds.find((sid) => getShapeDefinition(sid));
      if (firstLoaded) return `lib:${firstLoaded}`;
    }
    if (aiResult?.reconstructedSvg) {
      return 'ai:vector';
    }
    const topGeo = recognition.matches[0];
    if (topGeo && topGeo.confidence >= 0.72) {
      return `lib:${topGeo.shapeId}`;
    }
    return 'beautified';
  }, [aiResult, recognition.matches, strokes.length]);

  const selectedKey =
    userPickedKey && candidates.some((c) => c.key === userPickedKey)
      ? userPickedKey
      : recommendedKey;

  const activeCandidate = useMemo(
    () =>
      candidates.find((c) => c.key === selectedKey) ?? candidates[0] ?? null,
    [candidates, selectedKey],
  );

  const customName =
    customNameOverride !== null
      ? customNameOverride
      : activeCandidate?.label ?? '';

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const toPadPoint = useCallback((e: ReactPointerEvent<SVGSVGElement>): InkPoint => {
    const svg = svgPadRef.current;
    if (!svg) return { x: 0, y: 0 };
    const ctm = typeof svg.getScreenCTM === 'function' ? svg.getScreenCTM() : null;
    if (ctm && typeof DOMPoint !== 'undefined') {
      const transformed = new DOMPoint(e.clientX, e.clientY).matrixTransform(
        ctm.inverse(),
      );
      return {
        x: Math.max(0, Math.min(PAD_WIDTH, transformed.x)),
        y: Math.max(0, Math.min(PAD_HEIGHT, transformed.y)),
      };
    }
    const rect = svg.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * PAD_WIDTH;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * PAD_HEIGHT;
    return {
      x: Math.max(0, Math.min(PAD_WIDTH, x)),
      y: Math.max(0, Math.min(PAD_HEIGHT, y)),
    };
  }, []);

  const markEraseSegment = useCallback(
    (fromPt: InkPoint, toPt: InkPoint) => {
      let changed = false;
      for (let i = 0; i < strokes.length; i++) {
        if (!markedEraseRef.current.has(i) && segmentHitsStroke(fromPt, toPt, strokes[i], 18)) {
          markedEraseRef.current.add(i);
          changed = true;
        }
      }
      if (changed) {
        setMarkedEraseIndices(new Set(markedEraseRef.current));
      }
    },
    [strokes],
  );

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toPadPoint(e);
    if (padMode === 'erase') {
      markedEraseRef.current.clear();
      setMarkedEraseIndices(new Set());
      lastEraserPtRef.current = pt;
      setErasingActive(true);
      setEraserTrail([{ x: pt.x, y: pt.y, t: performance.now() }]);
      markEraseSegment(pt, pt);
      return;
    }
    setAiResult(null);
    setUserPickedKey(null);
    setCustomNameOverride(null);
    setActiveStroke([pt]);
  };

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const pt = toPadPoint(e);
    if (padMode === 'erase') {
      if (!erasingActive) return;
      const now = performance.now();
      const prevPt = lastEraserPtRef.current ?? pt;
      lastEraserPtRef.current = pt;
      setEraserTrail((curr) => [...curr.filter((p) => now - p.t < 220).slice(-24), { x: pt.x, y: pt.y, t: now }]);
      markEraseSegment(prevPt, pt);
      return;
    }
    if (!activeStroke) return;
    const prev = activeStroke[activeStroke.length - 1];
    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 2) return;
    setActiveStroke((curr) => (curr ? [...curr, pt] : [pt]));
  };

  const handlePointerUp = () => {
    if (padMode === 'erase' && erasingActive) {
      setErasingActive(false);
      lastEraserPtRef.current = null;
      // Clone doomed indices BEFORE clearing ref so React state updater sees the snapshot
      const doomed = new Set(markedEraseRef.current);
      markedEraseRef.current.clear();
      setMarkedEraseIndices(new Set());
      if (doomed.size > 0) {
        setStrokes((prev) => prev.filter((_, idx) => !doomed.has(idx)));
        setAiResult(null);
        setUserPickedKey(null);
        setCustomNameOverride(null);
      }
      return;
    }
    if (!activeStroke) return;
    if (padMode === 'write' && activeStroke.length >= 1) {
      setStrokes((prev) => [...prev, activeStroke]);
    }
    setActiveStroke(null);
  };

  const handleUndo = () => {
    setAiResult(null);
    setUserPickedKey(null);
    setCustomNameOverride(null);
    setStrokes((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    setAiResult(null);
    setStrokes([]);
    setCustomNameOverride(null);
    setUserPickedKey(null);
  };

  const handleAiIdentify = async () => {
    if (!canGenerate) {
      toast.error('Local AI identification requires Tier A, B, or C hardware.');
      return;
    }
    if (strokes.length === 0) {
      toast.info('Sketch a shape on the pad first.');
      return;
    }
    const pngBase64 = renderStrokesToWhitePngBase64(strokes);
    if (!pngBase64) return;
    setAiLoading(true);
    try {
      const res =
        typeof fileId === 'number'
          ? await studyApi.recognizeSketch(fileId, pngBase64)
          : await diagramsApi.recognizeSketch(pngBase64);
      const collectedIds: string[] = [...res.suggested_shape_ids];
      for (const kw of res.search_keywords.slice(0, 3)) {
        const shapeHits = searchAllShapes(kw, {
          limit: 4,
          kind: 'shape',
          includeUnloadedPacks: true,
        });
        for (const h of shapeHits) {
          if (!collectedIds.includes(h.id)) collectedIds.push(h.id);
        }
      }
      if (collectedIds.length < 3) {
        for (const kw of res.search_keywords.slice(0, 2)) {
          const iconHits = searchAllShapes(kw, {
            limit: 3,
            kind: 'icon',
            includeUnloadedPacks: true,
          });
          for (const h of iconHits) {
            if (!collectedIds.includes(h.id)) collectedIds.push(h.id);
          }
        }
      }
      if (collectedIds.length === 0 && res.guessed_name) {
        const fallbackShapeHits = searchAllShapes(res.guessed_name, {
          limit: 6,
          kind: 'shape',
          includeUnloadedPacks: true,
        });
        for (const h of fallbackShapeHits) collectedIds.push(h.id);
        if (collectedIds.length === 0) {
          const fallbackIconHits = searchAllShapes(res.guessed_name, {
            limit: 4,
            kind: 'icon',
            includeUnloadedPacks: true,
          });
          for (const h of fallbackIconHits) collectedIds.push(h.id);
        }
      }

      // Warm any matched unloaded shape/icon packs
      const packHits = searchAllShapes(res.search_keywords.join(' ') || res.guessed_name, {
        limit: 8,
        kind: 'all',
        includeUnloadedPacks: true,
      });
      const packsToLoad = new Set(
        packHits.map((h) => h.packId).filter((p) => p !== 'core'),
      );
      await Promise.all([
        ...Array.from(packsToLoad).slice(0, 3).map((p) => loadShapePack(p)),
        ...collectedIds.slice(0, 6).map((sid) => ensureShapeLoaded(sid)),
      ]);

      setAiResult({
        guessedName: res.guessed_name,
        matchedIds: collectedIds.slice(0, 8),
        reconstructedSvg: res.reconstructed_svg ?? null,
      });
      setUserPickedKey(null);
      if (res.guessed_name) {
        setCustomNameOverride(res.guessed_name);
      }
      toast.success(`AI identified: ${res.guessed_name}`);
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'Could not identify sketch right now.',
      );
    } finally {
      setAiLoading(false);
    }
  };

  const resolveSvgPayload = () => {
    if (activeCandidate && activeCandidate.kind !== 'library') {
      return {
        name: customName.trim() || activeCandidate.label || 'Custom Ink Shape',
        svgBody: activeCandidate.svgBody,
        viewBox: activeCandidate.viewBox,
        width: activeCandidate.width,
        height: activeCandidate.height,
      };
    }
    return {
      name: customName.trim() || recognition.beautified.primitiveSummary || 'Custom Shape',
      svgBody: recognition.beautified.svgBody,
      viewBox: recognition.beautified.viewBox,
      width: recognition.beautified.width,
      height: recognition.beautified.height,
    };
  };

  const handleSaveToLibrary = () => {
    if (strokes.length === 0 || !recognition.beautified.svgBody) return;
    const p = resolveSvgPayload();
    saveCustomShape({
      name: p.name,
      svgBody: p.svgBody,
      viewBox: p.viewBox,
      defaultWidth: p.width,
      defaultHeight: p.height,
    });
    toast.success(`Saved "${p.name}" to My Custom Shapes.`);
  };

  const handleCopy = () => {
    if (!activeCandidate) return;
    if (activeCandidate.kind === 'library') {
      onCopyPayload({
        mode: 'library',
        shapeId: activeCandidate.shapeId,
        label: customName.trim() || activeCandidate.label,
      });
    } else {
      onCopyPayload({
        mode: 'custom',
        label: customName.trim() || activeCandidate.label,
        svgBody: activeCandidate.svgBody,
        viewBox: activeCandidate.viewBox,
        width: activeCandidate.width,
        height: activeCandidate.height,
      });
    }
    toast.success('Shape copied — press Ctrl+V on the canvas to paste anytime.');
  };

  const handleInsert = () => {
    if (!activeCandidate) return;
    if (activeCandidate.kind === 'library') {
      onInsertMatchedShape(
        activeCandidate.shapeId,
        customName.trim() || activeCandidate.label,
      );
    } else {
      onInsertCustomSvg({
        name: customName.trim() || activeCandidate.label,
        svgBody: activeCandidate.svgBody,
        viewBox: activeCandidate.viewBox,
        width: activeCandidate.width,
        height: activeCandidate.height,
      });
    }
    onClose();
  };

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-ink/45 p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Ink to Shape Pad"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line bg-paper-alt px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-lg border border-blue/30 bg-blue-wash text-blue-ink">
              <PenTool className="size-4" aria-hidden="true" />
            </span>
            <div>
              <h3 className="text-caption font-bold text-ink">
                Ink to Shape Pad
              </h3>
              <p className="text-[11px] text-muted">
                Draw any rough shape below — converts into a crisp diagram shape or matches our libraries
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Ink to Shape Pad"
            className="rounded-lg p-1.5 text-muted hover:bg-card hover:text-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        {/* Top Crisp Preview Strip (Word Ink Equation style) */}
        <div className="border-b border-line bg-paper/75 px-4 py-2.5">
          {candidates.length === 0 ? (
            <div className="flex h-16 items-center justify-center rounded-lg border border-dashed border-line/80 bg-card/50 text-[11.5px] text-muted">
              Sketch a shape on the grid (e.g. a database cylinder, diamond, class box, or custom icon) to preview crisp matches…
            </div>
          ) : (
            <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:thin]">
              {candidates.map((cand) => {
                const selected = activeCandidate?.key === cand.key;
                const libDef =
                  cand.kind === 'library'
                    ? getShapeDefinition(cand.shapeId)
                    : undefined;
                return (
                  <button
                    key={cand.key}
                    type="button"
                    onClick={() => {
                      setUserPickedKey(cand.key);
                      setCustomNameOverride(cand.label);
                    }}
                    className={cn(
                      'relative flex min-w-[116px] max-w-[146px] shrink-0 flex-col items-center gap-1 rounded-xl border p-2 text-center transition-all',
                      selected
                        ? 'border-blue bg-blue-wash/55 ring-1 ring-blue/40'
                        : 'border-line bg-card hover:border-blue/45',
                    )}
                  >
                    {selected && (
                      <span className="absolute right-1.5 top-1.5 flex size-4 items-center justify-center rounded-full bg-blue text-white">
                        <Check className="size-2.5" aria-hidden="true" />
                      </span>
                    )}
                    <div
                      className="flex size-9 items-center justify-center text-slate-600 dark:text-slate-200"
                      style={{
                        ['--vm-node-fill' as string]: 'var(--card)',
                        ['--vm-node-stroke' as string]: 'currentColor',
                      }}
                    >
                      {cand.kind === 'library' && libDef ? (
                        <ShapeThumbnail shape={libDef} className="size-8 text-ink" />
                      ) : cand.kind !== 'library' ? (
                        <svg
                          viewBox={cand.viewBox}
                          className="h-full w-full overflow-visible"
                          aria-hidden="true"
                          dangerouslySetInnerHTML={{
                            __html: sanitizeSvgMarkup(cand.svgBody),
                          }}
                        />
                      ) : null}
                    </div>
                    <span className="line-clamp-1 w-full text-[10.5px] font-semibold text-ink">
                      {cand.label}
                    </span>
                    <span className="line-clamp-1 w-full text-[9px] text-muted">
                      {cand.subtitleHint}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Center Ruled Drawing Grid */}
        <div className="p-4 pb-2">
          <div
            className="relative overflow-hidden rounded-xl border border-line shadow-inner"
            style={{
              backgroundColor: isDark ? '#0f172a' : '#fefcf3',
              backgroundImage: isDark
                ? 'linear-gradient(to right, rgba(148,163,184,0.12) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.12) 1px, transparent 1px)'
                : 'linear-gradient(to right, rgba(217,119,6,0.14) 1px, transparent 1px), linear-gradient(to bottom, rgba(217,119,6,0.14) 1px, transparent 1px)',
              backgroundSize: '26px 26px',
            }}
          >
            <svg
              ref={svgPadRef}
              viewBox={`0 0 ${PAD_WIDTH} ${PAD_HEIGHT}`}
              preserveAspectRatio="xMidYMid meet"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{
                cursor: padMode === 'write' ? PEN_CIRCLE_CURSOR : ERASER_CIRCLE_CURSOR,
              }}
              className="block aspect-[520/280] w-full max-h-[270px] touch-none select-none"
            >
              {allStrokes.map((stroke, idx) => {
                const isMarkedErase = idx < strokes.length && markedEraseIndices.has(idx);
                return (
                  <path
                    key={idx}
                    d={pointsToSmoothSvgPath(stroke)}
                    fill="none"
                    stroke={isMarkedErase ? '#94a3b8' : isDark ? '#e2e8f0' : '#0f172a'}
                    strokeOpacity={isMarkedErase ? 0.25 : 1}
                    strokeWidth={3.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                );
              })}

              {/* Excalidraw-style tapered fading eraser tail */}
              {eraserTrail.length > 1 &&
                eraserTrail.slice(1).map((pt, idx) => {
                  const prev = eraserTrail[idx];
                  const ratio = (idx + 1) / eraserTrail.length;
                  return (
                    <line
                      key={`tail-${idx}`}
                      x1={prev.x}
                      y1={prev.y}
                      x2={pt.x}
                      y2={pt.y}
                      stroke="#94a3b8"
                      strokeOpacity={0.12 + ratio * 0.48}
                      strokeWidth={2 + ratio * 9}
                      strokeLinecap="round"
                    />
                  );
                })}
            </svg>
          </div>

          {/* Pad Controls Strip directly under Grid (Write / Erase / Undo / Clear / AI Identify) */}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPadMode('write')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                  padMode === 'write'
                    ? 'border-blue bg-blue-wash text-blue-ink'
                    : 'border-line bg-card text-ink hover:border-blue/40',
                )}
              >
                <PenTool className="size-3.5" aria-hidden="true" />
                <span>Write</span>
              </button>
              <button
                type="button"
                onClick={() => setPadMode('erase')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                  padMode === 'erase'
                    ? 'border-coral bg-coral-wash/70 text-coral-ink'
                    : 'border-line bg-card text-ink hover:border-coral/40',
                )}
              >
                <Eraser className="size-3.5" aria-hidden="true" />
                <span>Erase</span>
              </button>
              <button
                type="button"
                disabled={strokes.length === 0}
                onClick={handleUndo}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-2.5 py-1.5 text-[11px] font-medium text-ink hover:border-blue/40 disabled:opacity-40"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                <span>Undo Stroke</span>
              </button>
              <button
                type="button"
                disabled={strokes.length === 0}
                onClick={handleClear}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-2.5 py-1.5 text-[11px] font-medium text-coral hover:bg-coral-wash/35 disabled:opacity-40"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                <span>Clear</span>
              </button>
            </div>

            <button
              type="button"
              disabled={!canGenerate || strokes.length === 0 || aiLoading}
              onClick={() => void handleAiIdentify()}
              title={
                canGenerate
                  ? 'Use local vision AI to identify complex or custom symbols'
                  : 'AI sketch identification requires Tier A, B, or C hardware'
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue/40 bg-blue-wash/60 px-3 py-1.5 text-[11px] font-semibold text-blue-ink transition-colors hover:bg-blue-wash disabled:opacity-40"
            >
              {aiLoading ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="size-3.5" aria-hidden="true" />
              )}
              <span>{aiLoading ? 'Identifying…' : 'AI Identify'}</span>
            </button>
          </div>
        </div>

        {/* Footer: Shape Name + Save / Copy / Insert */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-paper-alt px-4 py-3">
          <div className="flex min-w-[170px] flex-1 items-center gap-2">
            <label htmlFor="ink-shape-name" className="text-[11px] font-semibold text-muted">
              Name
            </label>
            <input
              id="ink-shape-name"
              type="text"
              value={customName}
              onChange={(e) => setCustomNameOverride(e.target.value)}
              placeholder={activeCandidate?.label || 'Shape label…'}
              className="w-full max-w-[210px] rounded-lg border border-line bg-card px-2.5 py-1.5 text-[12px] text-ink placeholder:text-muted focus:border-blue focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              disabled={strokes.length === 0}
              onClick={handleSaveToLibrary}
              leadingIcon={<BookmarkPlus className="size-3.5" aria-hidden="true" />}
              title="Save straightened vector into My Custom Shapes library"
            >
              Save to My Shapes
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!activeCandidate}
              onClick={handleCopy}
              leadingIcon={<Copy className="size-3.5" aria-hidden="true" />}
              title="Copy selected shape for Ctrl+V paste on the diagram canvas"
            >
              Copy
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!activeCandidate}
              onClick={handleInsert}
              leadingIcon={<Plus className="size-3.5" aria-hidden="true" />}
            >
              Insert
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
