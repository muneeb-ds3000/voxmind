'use client';

/**
 * Upload drop zone (brief §9.1).
 *
 * The drag-over state is called out in the brief as "the single most satisfying
 * micro-interaction in the app", so it gets the spring: border goes solid blue,
 * background to blue-wash, the orb scales up, and surrounding custom format
 * icons pull inward while highlighting the detected file type.
 *
 * Every rejection states the ACTUAL numbers and the ACTUAL extension — "That
 * file is 68 MB. The limit is 50 MB." tells you what to do; "Invalid file"
 * does not.
 */

import { ClipboardPaste } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useCallback, useRef, useState } from 'react';

import { Companion } from '@/components/companion/Companion';
import { MagneticWrap } from '@/components/marketing/MagneticWrap';
import { cn } from '@/lib/utils/cn';
import { formatBytes } from '@/lib/utils/format';

/** Mirrors the backend's locked format set (Impl. Ref. §4). */
const ACCEPTED_EXTENSIONS = [
  'pdf', 'docx', 'doc', 'txt', 'epub', 'pptx', 'ppt', 'rtf', 'md', 'markdown',
  'jpg', 'jpeg', 'png', 'tiff', 'tif', 'heic', 'heif', 'webp',
];

const MAX_BYTES = 50 * 1024 * 1024;

type ZoneState = 'idle' | 'dragging' | 'invalid';
export type DraggedFormat = 'pdf' | 'docx' | 'pptx' | 'ocr' | 'txt' | null;

interface FloatingDropIcon {
  id: string;
  format: Exclude<DraggedFormat, null> | 'audio';
  label: string;
  src: string;
  left: string;
  top: string;
  idleRotate: number;
  floatY: number;
  pullX: number;
  pullY: number;
  duration: number;
}

const FLOATING_DROP_ICONS: readonly FloatingDropIcon[] = [
  {
    id: 'pdf',
    format: 'pdf',
    label: 'PDF',
    src: '/icons/floating/pdf.png',
    left: '8%',
    top: '22%',
    idleRotate: -10,
    floatY: -5,
    pullX: 34,
    pullY: 16,
    duration: 4.2,
  },
  {
    id: 'docx',
    format: 'docx',
    label: 'DOCX',
    src: '/icons/floating/docx.png',
    left: '6%',
    top: '54%',
    idleRotate: 8,
    floatY: 6,
    pullX: 38,
    pullY: 0,
    duration: 4.8,
  },
  {
    id: 'ocr',
    format: 'ocr',
    label: 'OCR',
    src: '/icons/floating/ocr.png',
    left: '11%',
    top: '82%',
    idleRotate: -6,
    floatY: -4,
    pullX: 30,
    pullY: -18,
    duration: 4.5,
  },
  {
    id: 'pptx',
    format: 'pptx',
    label: 'PPTX',
    src: '/icons/floating/pptx.png',
    left: '91%',
    top: '22%',
    idleRotate: 11,
    floatY: 5,
    pullX: -34,
    pullY: 16,
    duration: 4.6,
  },
  {
    id: 'txt',
    format: 'txt',
    label: 'TXT / MD',
    src: '/icons/floating/txt.png',
    left: '94%',
    top: '54%',
    idleRotate: -8,
    floatY: -6,
    pullX: -38,
    pullY: 0,
    duration: 4.1,
  },
  {
    id: 'wave',
    format: 'audio',
    label: 'AUDIO',
    src: '/icons/floating/wave.png',
    left: '89%',
    top: '82%',
    idleRotate: 7,
    floatY: 4,
    pullX: -30,
    pullY: -18,
    duration: 5.0,
  },
];

const DRAG_TITLES: Record<Exclude<DraggedFormat, null>, string> = {
  pdf: 'Drop PDF here',
  docx: 'Drop Word document here',
  pptx: 'Drop presentation here',
  ocr: 'Drop image for OCR here',
  txt: 'Drop text document here',
};

function mapExtensionToFormat(ext: string): DraggedFormat {
  if (ext === 'pdf') return 'pdf';
  if (ext === 'doc' || ext === 'docx' || ext === 'rtf') return 'docx';
  if (ext === 'ppt' || ext === 'pptx') return 'pptx';
  if (
    ext === 'jpg' ||
    ext === 'jpeg' ||
    ext === 'png' ||
    ext === 'tiff' ||
    ext === 'tif' ||
    ext === 'heic' ||
    ext === 'heif' ||
    ext === 'webp'
  ) {
    return 'ocr';
  }
  if (ext === 'txt' || ext === 'md' || ext === 'markdown' || ext === 'epub') {
    return 'txt';
  }
  return null;
}

export function detectDraggedFormat(dt: DataTransfer | null): DraggedFormat {
  if (!dt) return null;

  if (dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      const ext = dt.files[i]?.name.split('.').pop()?.toLowerCase() ?? '';
      const matched = mapExtensionToFormat(ext);
      if (matched) return matched;
    }
  }

  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (!item || item.kind !== 'file') continue;
      const mime = item.type.toLowerCase();
      if (mime === 'application/pdf') return 'pdf';
      if (
        mime.includes('wordprocessingml') ||
        mime === 'application/msword' ||
        mime === 'application/rtf' ||
        mime === 'text/rtf'
      ) {
        return 'docx';
      }
      if (mime.includes('presentationml') || mime.includes('powerpoint')) {
        return 'pptx';
      }
      if (mime.startsWith('image/')) return 'ocr';
      if (mime.startsWith('text/') || mime === 'application/epub+zip') {
        return 'txt';
      }
    }
  }

  return null;
}

export function DropZone({
  onFiles,
  onPasteText,
  disabled = false,
}: {
  onFiles: (files: File[]) => void;
  onPasteText?: () => void;
  disabled?: boolean;
}) {
  const [state, setState] = useState<ZoneState>('idle');
  const [draggedFormat, setDraggedFormat] = useState<DraggedFormat>(null);
  const [rejection, setRejection] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const reduceMotion = useReducedMotion();
  // Drag events fire per child element; a counter is the only reliable way to
  // know when the pointer has genuinely left the zone.
  const dragDepth = useRef(0);

  const validate = useCallback((files: File[]): { ok: File[]; error: string | null } => {
    const ok: File[] = [];
    for (const file of files) {
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      if (!ACCEPTED_EXTENSIONS.includes(ext)) {
        return { ok, error: `VoxMind can’t read .${ext} files.` };
      }
      if (file.size > MAX_BYTES) {
        return {
          ok,
          error: `That file is ${formatBytes(file.size)}. The limit is 50 MB.`,
        };
      }
      if (file.size === 0) {
        return { ok, error: `${file.name} is empty.` };
      }
      ok.push(file);
    }
    return { ok, error: null };
  }, []);

  const handleFiles = useCallback(
    (files: File[]) => {
      const { ok, error } = validate(files);
      setRejection(error);
      setState(error ? 'invalid' : 'idle');
      if (ok.length) onFiles(ok);
      if (error) window.setTimeout(() => setState('idle'), 2500);
    },
    [onFiles, validate],
  );

  const isDragging = state === 'dragging';
  const isInvalid = state === 'invalid';
  const dropHeading = isDragging
    ? draggedFormat
      ? DRAG_TITLES[draggedFormat]
      : 'Drop it here'
    : 'Drop a file, or browse';

  return (
    <div>
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          dragDepth.current += 1;
          if (!disabled) {
            setState('dragging');
            const fmt = detectDraggedFormat(e.dataTransfer);
            if (fmt) setDraggedFormat(fmt);
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) {
            const fmt = detectDraggedFormat(e.dataTransfer);
            if (fmt) {
              setDraggedFormat((prev) => (prev === fmt ? prev : fmt));
            }
          }
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          dragDepth.current -= 1;
          if (dragDepth.current <= 0) {
            dragDepth.current = 0;
            setState('idle');
            setDraggedFormat(null);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          dragDepth.current = 0;
          setDraggedFormat(null);
          if (disabled) return;
          handleFiles(Array.from(e.dataTransfer.files));
        }}
        className={cn(
          'relative overflow-hidden rounded-xl border-2 border-dashed px-6 py-8 sm:py-9 text-center',
          'transition-colors duration-[240ms]',
          isDragging && 'border-blue bg-blue-wash',
          isInvalid && 'border-coral bg-coral-wash',
          !isDragging && !isInvalid && 'border-[#D9E4F5] bg-paper-alt',
          disabled && 'opacity-60',
        )}
      >
        {/* Custom floating format artwork framing left & right margins */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 hidden select-none sm:block"
        >
          {FLOATING_DROP_ICONS.map((icon) => {
            const isMatched =
              isDragging && draggedFormat !== null && icon.format === draggedFormat;
            const isDimmed =
              isDragging && draggedFormat !== null && icon.format !== draggedFormat;

            return (
              <div
                key={icon.id}
                style={{ left: icon.left, top: icon.top }}
                className="absolute -translate-x-1/2 -translate-y-1/2"
              >
                <motion.div
                  animate={
                    reduceMotion
                      ? {
                          x: 0,
                          y: 0,
                          scale: isMatched ? 1.15 : 1,
                          rotate: icon.idleRotate,
                          opacity: isMatched ? 1 : isDimmed ? 0.25 : 0.55,
                        }
                      : isDragging
                        ? {
                            x: icon.pullX,
                            y: icon.pullY,
                            scale: isMatched ? 1.24 : isDimmed ? 0.9 : 1.08,
                            rotate: isMatched ? 0 : icon.idleRotate * 0.45,
                            opacity: isMatched ? 1 : isDimmed ? 0.28 : 0.82,
                          }
                        : {
                            x: 0,
                            y: [0, icon.floatY, 0],
                            scale: 1,
                            rotate: [
                              icon.idleRotate,
                              icon.idleRotate + (icon.floatY > 0 ? 3 : -3),
                              icon.idleRotate,
                            ],
                            opacity: 0.55,
                          }
                  }
                  transition={
                    isDragging || reduceMotion
                      ? { type: 'spring', stiffness: 260, damping: 20 }
                      : {
                          duration: icon.duration,
                          repeat: Infinity,
                          ease: 'easeInOut',
                        }
                  }
                  className={cn(
                    'flex flex-col items-center gap-1 rounded-xl p-1.5 transition-colors duration-200',
                    isMatched &&
                      'border-[1.5px] border-blue/50 bg-paper/95 shadow-md ring-2 ring-blue/20',
                  )}
                >
                  <div
                    style={{ backgroundImage: `url(${icon.src})` }}
                    className="size-9 bg-contain bg-center bg-no-repeat drop-shadow-xs md:size-10"
                  />
                  {isMatched && (
                    <span className="rounded-full bg-blue px-2 py-0.5 font-mono text-[9px] font-bold tracking-wide text-white">
                      {icon.label}
                    </span>
                  )}
                </motion.div>
              </div>
            );
          })}
        </div>

        {/* Center Drop Target Foreground */}
        <div className="relative z-10">
          <motion.div
            className="mx-auto mb-4 w-fit"
            animate={
              isDragging && !reduceMotion ? { scale: 1.06, y: -4 } : { scale: 1, y: 0 }
            }
            transition={{ duration: 0.24, ease: [0.34, 1.56, 0.64, 1] }}
          >
            <Companion mood={isInvalid ? 'concerned' : isDragging ? 'happy' : 'idle'} size="md" />
          </motion.div>

          {isInvalid && rejection ? (
            <p role="alert" className="font-display text-h3 font-bold text-coral-ink">
              {rejection}
            </p>
          ) : (
            <>
              <p className="font-display text-h2 font-bold text-ink">
                {dropHeading}
              </p>
              <p className="mx-auto mt-2 max-w-[50ch] text-body text-muted">
                PDF, Word, PowerPoint, EPUB, text, Markdown — or a photo of a page.
              </p>
              <p className="mt-2 text-caption text-muted">Up to 50 MB</p>
            </>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <MagneticWrap strength={0.22} maxOffset={8}>
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                disabled={disabled}
                className="inline-flex h-11 items-center rounded-md bg-blue px-5 font-display font-bold text-white transition-all duration-[140ms] ease-[var(--ease-spring)] hover:bg-blue-ink active:scale-[0.97] disabled:opacity-60"
              >
                Browse files
              </button>
            </MagneticWrap>
            {onPasteText && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onPasteText();
                }}
                disabled={disabled}
                className="inline-flex h-11 items-center gap-2 rounded-md border-[1.5px] border-line bg-card px-4 font-display font-bold text-ink transition-all duration-[140ms] ease-[var(--ease-spring)] hover:border-blue/50 hover:bg-blue-wash/60 hover:text-blue-ink active:scale-[0.97] disabled:opacity-60"
              >
                <ClipboardPaste className="size-4 text-blue-ink" aria-hidden="true" />
                Paste text
              </button>
            )}
          </div>
        </div>

        <input
          ref={inputRef}
          type="file"
          multiple
          className="sr-only"
          accept={ACCEPTED_EXTENSIONS.map((e) => `.${e}`).join(',')}
          onChange={(e) => {
            handleFiles(Array.from(e.target.files ?? []));
            // Reset so re-picking the same file still fires a change event.
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
}
