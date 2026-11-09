'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Layers,
  Loader2,
  Monitor,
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
  const isWord =
    filename.toLowerCase().endsWith('.docx') ||
    filename.toLowerCase().endsWith('.doc') ||
    fileType?.toLowerCase().includes('word');

  // Preview blob URL (PDF rendered view for PDF, PPTX, and DOCX)
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState(false);

  // For presentations: toggle between native visual slides and structured slide notes
  const [displayMode, setDisplayMode] = useState<'native' | 'notes'>('native');
  const [activeSlide, setActiveSlide] = useState(0);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    setLoadingPreview(true);
    setPreviewError(false);
    filesApi
      .rawBlobUrl(fileId)
      .then((url) => {
        setPreviewBlobUrl(url);
      })
      .catch(() => {
        setPreviewError(true);
      })
      .finally(() => setLoadingPreview(false));
  }, [fileId]);

  useEffect(() => {
    return () => {
      if (previewBlobUrl) {
        URL.revokeObjectURL(previewBlobUrl);
      }
    };
  }, [previewBlobUrl]);

  const handleDownloadOriginal = async () => {
    setDownloading(true);
    try {
      const url = await filesApi.rawBlobUrl(fileId, true);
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

  // Parse presentation slides from extracted text for notes breakdown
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
          ) : isWord ? (
            <FileText className="size-4 text-blue" />
          ) : (
            <BookOpen className="size-4 text-blue" />
          )}
          <span className="text-xs font-semibold text-ink">
            {isPdf
              ? 'Original PDF Document'
              : isPresentation
                ? 'Original Slide Deck'
                : isWord
                  ? 'Original Word Document'
                  : 'Original Source Document'}
          </span>
          <span className="rounded-full border border-line bg-paper px-2 py-0.5 text-[10px] text-muted truncate max-w-[200px]" title={filename}>
            {filename}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isPresentation && previewBlobUrl && (
            <div className="flex items-center rounded-lg border border-line bg-paper p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setDisplayMode('native')}
                className={cn(
                  'flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors',
                  displayMode === 'native'
                    ? 'bg-blue text-white shadow-2xs'
                    : 'text-muted hover:text-ink',
                )}
                title="View original slides exactly as designed"
              >
                <Monitor className="size-3" />
                <span>Original Slides</span>
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('notes')}
                className={cn(
                  'flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors',
                  displayMode === 'notes'
                    ? 'bg-blue text-white shadow-2xs'
                    : 'text-muted hover:text-ink',
                )}
                title="View slide-by-slide notes and figures"
              >
                <Layers className="size-3" />
                <span>Slide Notes</span>
              </button>
            </div>
          )}

          {isWord && previewBlobUrl && (
            <div className="flex items-center rounded-lg border border-line bg-paper p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setDisplayMode('native')}
                className={cn(
                  'flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors',
                  displayMode === 'native'
                    ? 'bg-blue text-white shadow-2xs'
                    : 'text-muted hover:text-ink',
                )}
                title="View original Word pages exactly as formatted"
              >
                <FileText className="size-3" />
                <span>Original Pages</span>
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('notes')}
                className={cn(
                  'flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors',
                  displayMode === 'notes'
                    ? 'bg-blue text-white shadow-2xs'
                    : 'text-muted hover:text-ink',
                )}
                title="View extracted text"
              >
                <Layers className="size-3" />
                <span>Extracted Text</span>
              </button>
            </div>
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
        {loadingPreview ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-muted">
            <Loader2 className="size-6 animate-spin text-blue" />
            <span className="text-xs">
              {isPresentation
                ? 'Rendering presentation slides…'
                : isWord
                  ? 'Rendering Word document pages…'
                  : 'Loading original document…'}
            </span>
          </div>
        ) : previewBlobUrl && displayMode === 'native' ? (
          /* Exact native visual document view (renders PDF, PPTX slides, and Word pages) */
          <iframe
            src={previewBlobUrl}
            className="size-full rounded-xl border border-line bg-paper shadow-2xs"
            title={`Original view of ${filename}`}
          />
        ) : isPresentation && displayMode === 'notes' ? (
          /* Interactive Slide Notes & Diagrams View */
          <div className="flex h-full flex-col">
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

                <div className="space-y-2 text-xs text-ink leading-relaxed">
                  {slides[activeSlide].lines.map((l, i) => (
                    <p key={i} className={cn(l.startsWith('- ') && 'pl-2')}>
                      {l}
                    </p>
                  ))}
                </div>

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
          /* Fallback when native preview couldn't be generated */
          <div className="h-full overflow-y-auto p-4 space-y-3 rounded-xl border border-line bg-paper">
            <div className="flex items-center justify-between rounded-lg bg-paper-alt p-3 text-xs text-muted">
              <span>Original document text and layout for {filename}.</span>
              <Button size="sm" onClick={() => void handleDownloadOriginal()}>
                Download Original File
              </Button>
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
