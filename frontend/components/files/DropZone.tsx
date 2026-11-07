'use client';

/**
 * Upload drop zone (brief §9.1).
 *
 * The drag-over state is called out in the brief as "the single most satisfying
 * micro-interaction in the app", so it gets the spring: border goes solid blue,
 * background to blue-wash, the orb scales up.
 *
 * Every rejection states the ACTUAL numbers and the ACTUAL extension — "That
 * file is 68 MB. The limit is 50 MB." tells you what to do; "Invalid file"
 * does not.
 */

import { motion, useReducedMotion } from 'motion/react';
import { useCallback, useRef, useState } from 'react';

import { Companion } from '@/components/companion/Companion';
import { Chip } from '@/components/ui/Card';
import { cn } from '@/lib/utils/cn';
import { formatBytes } from '@/lib/utils/format';

/** Mirrors the backend's locked format set (Impl. Ref. §4). */
const ACCEPTED_EXTENSIONS = [
  'pdf', 'docx', 'doc', 'txt', 'epub', 'pptx', 'ppt', 'rtf', 'md', 'markdown',
  'jpg', 'jpeg', 'png', 'tiff', 'tif', 'heic', 'heif', 'webp',
];

const FORMAT_PILLS = [
  { label: 'PDF', tone: 'blue' as const },
  { label: 'Word (DOCX)', tone: 'blue' as const },
  { label: 'PowerPoint', tone: 'blue' as const },
  { label: 'EPUB & Markdown', tone: 'mint' as const },
  { label: 'Images & Scanned OCR', tone: 'amber' as const },
];

const MAX_BYTES = 50 * 1024 * 1024;

type ZoneState = 'idle' | 'dragging' | 'invalid';

export function DropZone({
  onFiles,
  disabled = false,
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
}) {
  const [state, setState] = useState<ZoneState>('idle');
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

  return (
    <div>
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          dragDepth.current += 1;
          if (!disabled) setState('dragging');
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={(e) => {
          e.preventDefault();
          dragDepth.current -= 1;
          if (dragDepth.current <= 0) setState('idle');
        }}
        onDrop={(e) => {
          e.preventDefault();
          dragDepth.current = 0;
          if (disabled) return;
          handleFiles(Array.from(e.dataTransfer.files));
        }}
        className={cn(
          'relative rounded-xl border-2 border-dashed px-6 py-14 text-center',
          'transition-colors duration-[240ms]',
          isDragging && 'border-blue bg-blue-wash',
          isInvalid && 'border-coral bg-coral-wash',
          !isDragging && !isInvalid && 'border-[#D9E4F5] bg-paper-alt',
          disabled && 'opacity-60',
        )}
      >
        <motion.div
          className="mx-auto mb-4 w-fit"
          animate={
            isDragging && !reduceMotion ? { scale: 1.06, y: -4 } : { scale: 1, y: 0 }
          }
          transition={{ duration: 0.24, ease: [0.34, 1.56, 0.64, 1] }}
        >
          <Companion mood={isInvalid ? 'concerned' : 'idle'} size="md" />
        </motion.div>

        {isInvalid && rejection ? (
          <p role="alert" className="font-display text-h3 font-bold text-coral-ink">
            {rejection}
          </p>
        ) : (
          <>
            <p className="font-display text-h2 font-bold text-ink">
              {isDragging ? 'Drop it here' : 'Drop a file, or browse'}
            </p>
            <p className="mx-auto mt-2 max-w-[50ch] text-body text-muted">
              PDF, Word, PowerPoint, EPUB, text, Markdown — or a photo of a page.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {FORMAT_PILLS.map((pill) => (
                <Chip key={pill.label} tone={pill.tone}>
                  {pill.label}
                </Chip>
              ))}
            </div>
            <p className="mt-2.5 text-caption text-muted">Up to 50 MB · Processed locally on this device</p>
          </>
        )}

        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={disabled}
          className="mt-5 inline-flex h-11 items-center rounded-md bg-blue px-5 font-display font-bold text-white transition-all duration-[140ms] ease-[var(--ease-spring)] hover:bg-blue-ink active:scale-[0.97] disabled:opacity-60"
        >
          Browse files
        </button>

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
