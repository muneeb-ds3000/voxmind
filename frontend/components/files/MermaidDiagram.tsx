'use client';

/**
 * Interactive Mermaid diagram viewer with zoom/pan controls, fullscreen modal,
 * copy source, SVG/PNG download, and optional AI regeneration on syntax failure.
 */

import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  RefreshCw,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { usePrefs } from '@/lib/stores/prefs';
import { cn } from '@/lib/utils/cn';

interface MermaidDiagramProps {
  code: string;
  title?: string;
  className?: string;
  onRegenerate?: () => void;
  isRegenerating?: boolean;
}

export function MermaidDiagram({
  code,
  title = 'Diagram',
  className,
  onRegenerate,
  isRegenerating = false,
}: MermaidDiagramProps) {
  const rawId = useId();
  const domId = `mermaid-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const prefs = usePrefs();
  const [svgHtml, setSvgHtml] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number; startX: number; startY: number } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const fullscreenViewportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    const trimmed = code.trim();
    if (!trimmed) {
      Promise.resolve().then(() => {
        if (cancelled) return;
        setSvgHtml('');
        setErrorMsg('No diagram markup provided.');
      });
      return () => {
        cancelled = true;
      };
    }

    (async () => {
      try {
        const mermaidMod = await import('mermaid');
        if (cancelled) return;
        const mermaid = mermaidMod.default;
        const themeMode =
          (typeof document !== 'undefined' && document.documentElement.dataset.theme) ||
          prefs.theme ||
          'paper';

        const themeVariablesByTheme: Record<string, Record<string, string>> = {
          dark: {
            background: '#171E28',
            primaryColor: '#1E293B',
            primaryBorderColor: '#60A5FA',
            primaryTextColor: '#E8EDF4',
            secondaryColor: '#1A2B45',
            secondaryBorderColor: '#93C5FD',
            secondaryTextColor: '#E8EDF4',
            lineColor: '#94A3B8',
            edgeLabelBackground: '#1C2430',
            tertiaryColor: '#1C2430',
            fontFamily: 'Plus Jakarta Sans, Segoe UI, sans-serif',
            fontSize: '13px',
          },
          midnight: {
            background: '#0C1017',
            primaryColor: '#141B26',
            primaryBorderColor: '#60A5FA',
            primaryTextColor: '#EDF2F8',
            secondaryColor: '#101827',
            secondaryBorderColor: '#93C5FD',
            secondaryTextColor: '#EDF2F8',
            lineColor: '#8D9BB0',
            edgeLabelBackground: '#10141C',
            tertiaryColor: '#10141C',
            fontFamily: 'Plus Jakarta Sans, Segoe UI, sans-serif',
            fontSize: '13px',
          },
          nord: {
            background: '#232A38',
            primaryColor: '#2E3748',
            primaryBorderColor: '#88C0D0',
            primaryTextColor: '#E5ECF5',
            secondaryColor: '#283040',
            secondaryBorderColor: '#81A1C1',
            secondaryTextColor: '#E5ECF5',
            lineColor: '#99A8C2',
            edgeLabelBackground: '#283040',
            tertiaryColor: '#283040',
            fontFamily: 'Plus Jakarta Sans, Segoe UI, sans-serif',
            fontSize: '13px',
          },
          sepia: {
            background: '#FAF4E6',
            primaryColor: '#EFE6D3',
            primaryBorderColor: '#2563EB',
            primaryTextColor: '#2C241B',
            secondaryColor: '#E5EAF4',
            secondaryBorderColor: '#1E40AF',
            secondaryTextColor: '#2C241B',
            lineColor: '#6C5F51',
            edgeLabelBackground: '#FAF4E6',
            tertiaryColor: '#FAF4E6',
            fontFamily: 'Plus Jakarta Sans, Segoe UI, sans-serif',
            fontSize: '13px',
          },
          sage: {
            background: '#F8FBF8',
            primaryColor: '#E6F0E8',
            primaryBorderColor: '#2F7D57',
            primaryTextColor: '#1E2D24',
            secondaryColor: '#EEF5EF',
            secondaryBorderColor: '#4A7C64',
            secondaryTextColor: '#1E2D24',
            lineColor: '#556B5E',
            edgeLabelBackground: '#F8FBF8',
            tertiaryColor: '#EEF3EE',
            fontFamily: 'Plus Jakarta Sans, Segoe UI, sans-serif',
            fontSize: '13px',
          },
          paper: {
            background: '#FFFFFF',
            primaryColor: '#EEF5FF',
            primaryBorderColor: '#2563EB',
            primaryTextColor: '#1E293B',
            secondaryColor: '#F8FAFC',
            secondaryBorderColor: '#64748B',
            secondaryTextColor: '#1E293B',
            lineColor: '#475569',
            edgeLabelBackground: '#FFFFFF',
            tertiaryColor: '#F8FAFC',
            fontFamily: 'Plus Jakarta Sans, Segoe UI, sans-serif',
            fontSize: '13px',
          },
        };

        mermaid.initialize({
          startOnLoad: false,
          theme: 'base',
          securityLevel: 'strict',
          flowchart: {
            useMaxWidth: false,
            htmlLabels: false,
            curve: 'basis',
            nodeSpacing: 44,
            rankSpacing: 52,
            padding: 14,
          },
          themeVariables: themeVariablesByTheme[themeMode] ?? themeVariablesByTheme.paper,
        });

        const renderTargetId = `${domId}-${Date.now()}`;
        const { svg } = await mermaid.render(renderTargetId, trimmed);
        if (cancelled) return;
        setSvgHtml(svg);
        setErrorMsg(null);
        setZoom(1);
        setPan({ x: 0, y: 0 });
      } catch (err) {
        if (cancelled) return;
        setSvgHtml('');
        const msg = err instanceof Error ? err.message : 'Invalid Mermaid syntax.';
        setErrorMsg(msg);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [code, domId, prefs.theme]);

  useEffect(() => {
    const attach = (el: HTMLDivElement | null) => {
      if (!el) return undefined;
      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const rawDelta = -e.deltaY;
        if (rawDelta === 0) return;
        const step = Math.abs(rawDelta) >= 40 ? (rawDelta > 0 ? 0.14 : -0.14) : rawDelta * 0.0025;
        setZoom((z) => Math.min(2.8, Math.max(0.35, Number((z + step).toFixed(2)))));
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    };
    const cleanupNormal = attach(viewportRef.current);
    const cleanupFull = fullscreen ? attach(fullscreenViewportRef.current) : undefined;
    return () => {
      cleanupNormal?.();
      cleanupFull?.();
    };
  }, [fullscreen, svgHtml, showSource, errorMsg]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen]);

  const handleCopySource = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      toast.success('Copied Mermaid diagram source.');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('Clipboard access unavailable.');
    }
  };

  const handleDownloadSvg = () => {
    if (!svgHtml) return;
    const blob = new Blob([svgHtml], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'diagram'}.svg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadPng = () => {
    if (!svgHtml) return;
    // Parse dimensions and encode as UTF-8 data URI (never taints canvas when htmlLabels=false)
    const vbMatch = svgHtml.match(/viewBox=["'][\d.\s-]+?\s+([\d.]+)\s+([\d.]+)["']/i);
    const wMatch = svgHtml.match(/\bwidth=["']([\d.]+)(?:px)?["']/i);
    const hMatch = svgHtml.match(/\bheight=["']([\d.]+)(?:px)?["']/i);
    const fallbackW = vbMatch ? Math.ceil(Number.parseFloat(vbMatch[1])) : 900;
    const fallbackH = vbMatch ? Math.ceil(Number.parseFloat(vbMatch[2])) : 650;
    const intrinsicW = Math.max(400, Math.round(wMatch ? Number.parseFloat(wMatch[1]) : fallbackW));
    const intrinsicH = Math.max(300, Math.round(hMatch ? Number.parseFloat(hMatch[1]) : fallbackH));

    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgHtml)}`;
    const img = new window.Image();
    img.onload = () => {
      try {
        const scale = 2;
        const w = Math.max(intrinsicW, img.naturalWidth || img.width || intrinsicW);
        const h = Math.max(intrinsicH, img.naturalHeight || img.height || intrinsicH);
        const canvas = document.createElement('canvas');
        canvas.width = w * scale;
        canvas.height = h * scale;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          toast.error('Canvas context unavailable for PNG export.');
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob((pngBlob) => {
          if (!pngBlob) {
            toast.error('Could not export PNG image.');
            return;
          }
          const pngUrl = URL.createObjectURL(pngBlob);
          const a = document.createElement('a');
          a.href = pngUrl;
          a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'diagram'}.png`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(pngUrl);
        }, 'image/png');
      } catch {
        toast.error('PNG export is blocked by browser security for this diagram; try SVG export.');
      }
    };
    img.onerror = () => {
      toast.error('Failed to rasterize SVG into PNG.');
    };
    img.src = dataUrl;
  };

  const onMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !svgHtml) return;
    setIsDragging(true);
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      startX: pan.x,
      startY: pan.y,
    };
  };

  const onMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDragging || !dragStartRef.current) return;
    setPan({
      x: dragStartRef.current.startX + (e.clientX - dragStartRef.current.x),
      y: dragStartRef.current.startY + (e.clientY - dragStartRef.current.y),
    });
  };

  const stopDrag = () => {
    setIsDragging(false);
    dragStartRef.current = null;
  };

  const renderSurface = (inFullscreen: boolean) => (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-xl border border-line bg-card shadow-xs',
        inFullscreen ? 'h-full w-full' : className,
      )}
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-paper-alt px-3 py-2 text-xs">
        <span className="font-semibold text-ink truncate max-w-[200px]">{title}</span>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
            title="Zoom out"
            className="rounded-md border border-line bg-card p-1 text-muted hover:text-ink"
          >
            <ZoomOut className="size-3.5" />
          </button>
          <span className="min-w-[42px] text-center font-mono text-[11px] text-muted">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.6, Number((z + 0.15).toFixed(2))))}
            title="Zoom in"
            className="rounded-md border border-line bg-card p-1 text-muted hover:text-ink"
          >
            <ZoomIn className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            title="Reset zoom & pan"
            className="rounded-md border border-line bg-card p-1 text-muted hover:text-ink"
          >
            <RotateCcw className="size-3.5" />
          </button>

          <div className="mx-1 h-4 w-px bg-line" aria-hidden="true" />

          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            title="Toggle Mermaid source"
            className={cn(
              'rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
              showSource
                ? 'border-blue bg-blue-wash text-blue-ink'
                : 'border-line bg-card text-muted hover:text-ink',
            )}
          >
            <Code2 className="inline size-3 mr-1" />
            Source
          </button>
          <button
            type="button"
            onClick={() => void handleCopySource()}
            title="Copy Mermaid source"
            className="rounded-md border border-line bg-card p-1 text-muted hover:text-ink"
          >
            {copied ? <Check className="size-3.5 text-mint" /> : <Copy className="size-3.5" />}
          </button>
          {svgHtml && (
            <>
              <button
                type="button"
                onClick={handleDownloadSvg}
                title="Download vector SVG"
                className="inline-flex items-center gap-1 rounded-md border border-line bg-card px-2 py-1 text-[11px] font-medium text-muted hover:text-ink"
              >
                <Download className="size-3" />
                SVG
              </button>
              <button
                type="button"
                onClick={handleDownloadPng}
                title="Download crisp PNG"
                className="inline-flex items-center gap-1 rounded-md border border-line bg-card px-2 py-1 text-[11px] font-medium text-muted hover:text-ink"
              >
                <ImageIcon className="size-3" />
                PNG
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setFullscreen((v) => !v)}
            title={inFullscreen ? 'Exit fullscreen' : 'Fullscreen diagram'}
            className="rounded-md border border-line bg-card p-1 text-muted hover:text-ink"
          >
            {inFullscreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          </button>
        </div>
      </div>

      {/* Body */}
      {showSource ? (
        <pre className="max-h-[420px] overflow-auto bg-paper p-4 font-mono text-xs text-ink whitespace-pre-wrap">
          {code}
        </pre>
      ) : errorMsg ? (
        <div className="p-5 space-y-3 bg-coral-wash/35">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="size-4.5 text-coral shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <p className="font-semibold text-ink">Diagram couldn’t render cleanly</p>
              <p className="text-muted break-words">{errorMsg}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onRegenerate && (
              <button
                type="button"
                onClick={onRegenerate}
                disabled={isRegenerating}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue px-3 py-1.5 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
              >
                <RefreshCw className={cn('size-3.5', isRegenerating && 'animate-spin')} />
                <span>{isRegenerating ? 'Regenerating…' : 'Regenerate Diagram'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowSource(true)}
              className="rounded-lg border border-line bg-card px-3 py-1.5 text-xs font-medium text-ink hover:bg-paper-alt"
            >
              Inspect Mermaid Code
            </button>
          </div>
        </div>
      ) : (
        <div
          ref={inFullscreen ? fullscreenViewportRef : viewportRef}
          onMouseDown={onMouseDown}
          onMouseMove={onMouseMove}
          onMouseUp={stopDrag}
          onMouseLeave={stopDrag}
          className={cn(
            'relative overflow-hidden bg-paper/40 flex items-center justify-center select-none',
            inFullscreen ? 'flex-1' : 'min-h-[260px] max-h-[520px]',
            isDragging ? 'cursor-grabbing' : 'cursor-grab',
          )}
        >
          <div
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
            }}
            className="p-4 transition-transform duration-75 [&_svg]:max-w-none"
            dangerouslySetInnerHTML={{ __html: svgHtml }}
          />
          <span className="pointer-events-none absolute bottom-2 right-3 rounded bg-paper/80 px-2 py-0.5 text-[10px] text-muted">
            Drag to pan · Ctrl+Scroll to zoom
          </span>
        </div>
      )}
    </div>
  );

  return (
    <>
      {renderSurface(false)}
      {fullscreen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-ink/55 p-4 backdrop-blur-xs"
            onClick={() => setFullscreen(false)}
            role="dialog"
            aria-modal="true"
          >
            <div className="h-[90vh] w-[94vw]" onClick={(e) => e.stopPropagation()}>
              {renderSurface(true)}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
