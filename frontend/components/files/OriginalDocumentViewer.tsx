'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Grid,
  Layers,
  Loader2,
  Presentation,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { filesApi } from '@/lib/api/endpoints';
import { cn } from '@/lib/utils/cn';

interface OriginalDocumentViewerProps {
  fileId: number;
  filename: string;
  extractedText: string;
  fileType?: string | null;
}

interface SlideItem {
  id: number;
  title: string;
  lines: string[];
  images: Array<{ index: number; description: string }>;
}

export function OriginalDocumentViewer({
  fileId,
  filename,
  extractedText,
  fileType,
}: OriginalDocumentViewerProps) {
  const isPdf = filename.toLowerCase().endsWith('.pdf');
  const isPresentation =
    filename.toLowerCase().endsWith('.pptx') ||
    filename.toLowerCase().endsWith('.ppt') ||
    fileType?.toLowerCase().includes('presentation');

  // PDF blob URL state
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState(false);

  // Presentation slides state
  const [activeSlide, setActiveSlide] = useState(0);
  const [viewMode, setViewMode] = useState<'card' | 'scroll'>('card');
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (isPdf && !pdfBlobUrl) {
      setLoadingPdf(true);
      setPdfError(false);
      filesApi
        .rawBlobUrl(fileId)
        .then((url) => {
          setPdfBlobUrl(url);
        })
        .catch(() => {
          setPdfError(true);
          toast.error('Failed to load PDF preview.');
        })
        .finally(() => setLoadingPdf(false));
    }
  }, [isPdf, fileId, pdfBlobUrl]);

  useEffect(() => {
    return () => {
      if (pdfBlobUrl) {
        URL.revokeObjectURL(pdfBlobUrl);
      }
    };
  }, [pdfBlobUrl]);

  const handleDownloadOriginal = async () => {
    setDownloading(true);
    try {
      const url = await filesApi.rawBlobUrl(fileId);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      toast.success(`Downloaded ${filename}`);
    } catch {
      toast.error('Could not download original file.');
    } finally {
      setDownloading(false);
    }
  };

  // Parse presentation slides from extracted text
  const slides: SlideItem[] = useMemo(() => {
    if (!extractedText) return [];
    const lines = extractedText.split('\n');
    const result: SlideItem[] = [];

    let current: SlideItem = {
      id: 1,
      title: 'Slide 1: Overview',
      lines: [],
      images: [],
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (line.startsWith('## ')) {
        if (current.lines.length > 0 || current.images.length > 0 || result.length > 0) {
          result.push(current);
        }
        current = {
          id: result.length + 1,
          title: line.replace(/^##\s*/, ''),
          lines: [],
          images: [],
        };
      } else if (line.startsWith('[Embedded image ')) {
        const match = line.match(/\[Embedded image (\d+):\s*(.*?)\]/);
        if (match) {
          current.images.push({
            index: Number.parseInt(match[1], 10),
            description: match[2] || '',
          });
        }
      } else if (line) {
        current.lines.push(line);
      }
    }

    if (current.lines.length > 0 || current.images.length > 0) {
      result.push(current);
    }

    return result.length > 0
      ? result
      : [
          {
            id: 1,
            title: filename,
            lines: lines.filter((l) => l.trim()),
            images: [],
          },
        ];
  }, [extractedText, filename]);

  return (
    <div className="flex h-full flex-col">
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
        <div className="flex items-center gap-2">
          {isPresentation ? (
            <Presentation className="size-4 text-blue" />
          ) : (
            <BookOpen className="size-4 text-blue" />
          )}
          <span className="text-xs font-semibold text-ink">
            {isPdf
              ? 'Original PDF Document'
              : isPresentation
                ? 'Slide Deck Presentation'
                : 'Original Source Document'}
          </span>
          <span className="rounded-full border border-line bg-paper px-2 py-0.5 text-[10px] text-muted">
            {filename}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isPresentation && (
            <button
              type="button"
              onClick={() => setViewMode(viewMode === 'card' ? 'scroll' : 'card')}
              className="flex items-center gap-1 rounded-md border border-line bg-paper px-2 py-1 text-[11px] font-medium text-muted hover:bg-paper-alt hover:text-ink transition-colors"
              title={viewMode === 'card' ? 'View all slides' : 'View single slide'}
            >
              {viewMode === 'card' ? (
                <>
                  <Layers className="size-3" />
                  <span>All Slides</span>
                </>
              ) : (
                <>
                  <Grid className="size-3" />
                  <span>Single Slide</span>
                </>
              )}
            </button>
          )}

          <Button
            variant="secondary"
            size="sm"
            className="h-7 px-2 text-[11px]"
            leadingIcon={<Download className="size-3 text-muted" />}
            onClick={() => void handleDownloadOriginal()}
            disabled={downloading}
          >
            Download
          </Button>
        </div>
      </div>

      {/* Main viewer body */}
      <div className="flex-1 overflow-hidden pt-3">
        {isPdf ? (
          loadingPdf ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-muted">
              <Loader2 className="size-6 animate-spin text-blue" />
              <span className="text-xs">Loading original PDF preview…</span>
            </div>
          ) : pdfError ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <p className="text-xs text-coral-ink">Could not render PDF preview inside this window.</p>
              <Button size="sm" onClick={() => void handleDownloadOriginal()}>
                Download Original PDF
              </Button>
            </div>
          ) : pdfBlobUrl ? (
            <iframe
              src={pdfBlobUrl}
              className="size-full rounded-xl border border-line bg-paper shadow-2xs"
              title={`Original view of ${filename}`}
            />
          ) : null
        ) : isPresentation ? (
          viewMode === 'card' ? (
            /* Single Slide Mode with Presentation Card */
            <div className="flex h-full flex-col">
              {/* Slide Navigator Controls */}
              <div className="mb-3 flex items-center justify-between rounded-lg bg-paper-alt px-3 py-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setActiveSlide((prev) => Math.max(0, prev - 1))}
                  disabled={activeSlide === 0}
                  className="flex items-center gap-1 font-medium text-muted hover:text-ink disabled:opacity-40 transition-opacity"
                >
                  <ChevronLeft className="size-3.5" />
                  <span>Prev</span>
                </button>

                <span className="font-semibold text-ink">
                  Slide {activeSlide + 1} of {slides.length}
                </span>

                <button
                  type="button"
                  onClick={() => setActiveSlide((prev) => Math.min(slides.length - 1, prev + 1))}
                  disabled={activeSlide >= slides.length - 1}
                  className="flex items-center gap-1 font-medium text-muted hover:text-ink disabled:opacity-40 transition-opacity"
                >
                  <span>Next</span>
                  <ChevronRight className="size-3.5" />
                </button>
              </div>

              {/* Active Slide Card */}
              {slides[activeSlide] && (
                <div className="flex-1 overflow-y-auto rounded-xl border-[1.5px] border-blue/20 bg-paper p-5 shadow-xs">
                  <div className="mb-3 flex items-center justify-between border-b border-line pb-2">
                    <h4 className="font-display text-base font-bold text-ink">
                      {slides[activeSlide].title}
                    </h4>
                    <span className="rounded bg-blue-wash px-2 py-0.5 text-[10px] font-bold text-blue-ink">
                      Slide #{slides[activeSlide].id}
                    </span>
                  </div>

                  {/* Slide text content */}
                  <div className="space-y-2 text-xs text-ink leading-relaxed">
                    {slides[activeSlide].lines.map((l, i) => (
                      <p key={i} className={cn(l.startsWith('- ') && 'pl-2')}>
                        {l}
                      </p>
                    ))}
                  </div>

                  {/* Slide Embedded Diagrams */}
                  {slides[activeSlide].images.length > 0 && (
                    <div className="mt-4 space-y-3 border-t border-line pt-3">
                      <span className="text-[11px] font-semibold text-muted uppercase tracking-wider">
                        Slide Diagrams & Figures
                      </span>
                      {slides[activeSlide].images.map((img) => (
                        <div
                          key={img.index}
                          className="flex flex-col items-center rounded-lg border border-line bg-paper-alt p-3 shadow-2xs"
                        >
                          <img
                            src={filesApi.embeddedImageUrl(fileId, `img_${img.index}.png`)}
                            alt={`Diagram ${img.index}`}
                            onError={(e) => {
                              // Fallback to jpeg if png fails
                              const target = e.currentTarget;
                              if (!target.src.endsWith('.jpeg')) {
                                target.src = filesApi.embeddedImageUrl(fileId, `img_${img.index}.jpeg`);
                              }
                            }}
                            className="max-h-52 w-auto object-contain rounded-md border border-line/70 bg-paper p-1"
                          />
                          {img.description && (
                            <p className="mt-2 text-center text-[11px] text-muted">
                              {img.description}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            /* Scroll All Slides Mode */
            <div className="h-full overflow-y-auto space-y-4 pr-1">
              {slides.map((slide, sIdx) => (
                <div
                  key={sIdx}
                  className="rounded-xl border border-line bg-paper p-4 shadow-2xs"
                >
                  <div className="mb-2 flex items-center justify-between border-b border-line pb-1.5">
                    <span className="text-xs font-bold text-ink">{slide.title}</span>
                    <span className="rounded bg-paper-alt px-1.5 py-0.5 text-[10px] text-muted">
                      #{slide.id}
                    </span>
                  </div>
                  <div className="space-y-1.5 text-xs text-ink">
                    {slide.lines.map((l, i) => (
                      <p key={i} className={cn(l.startsWith('- ') && 'pl-2')}>
                        {l}
                      </p>
                    ))}
                  </div>
                  {slide.images.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {slide.images.map((img) => (
                        <img
                          key={img.index}
                          src={filesApi.embeddedImageUrl(fileId, `img_${img.index}.png`)}
                          alt={`Diagram ${img.index}`}
                          onError={(e) => {
                            const target = e.currentTarget;
                            if (!target.src.endsWith('.jpeg')) {
                              target.src = filesApi.embeddedImageUrl(fileId, `img_${img.index}.jpeg`);
                            }
                          }}
                          className="max-h-36 object-contain rounded border border-line bg-paper p-1"
                        />
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )
        ) : (
          /* General Document Layout View */
          <div className="h-full overflow-y-auto p-4 space-y-3 rounded-xl border border-line bg-paper">
            <div className="rounded-lg bg-paper-alt p-3 text-xs text-muted">
              Original formatted text and extracted layout for {filename}.
            </div>
            <div className="whitespace-pre-wrap text-xs text-ink leading-relaxed">
              {extractedText}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
