'use client';

/**
 * Renders extracted text as two clearly labelled sections (brief §8.5).
 *
 * Body text and image descriptions arrive in one `extracted_text` field, and
 * separating them for display is a presentation decision — they read
 * completely differently and a reader deserves to know which is which.
 *
 * The body is Markdown, not plain text. Extraction emits tables as Markdown
 * tables and recovers the document's headings from its typography, so rendering
 * this as raw paragraphs showed the reader literal `##` and rows of `|` — the
 * exact failure `MarkdownView` was written to prevent for Summarize output.
 *
 * Fallbacks are the important part. If the parser finds nothing, EVERYTHING
 * renders as body: a presentation bug must never hide the user's document.
 */

import { ChevronDown, ExternalLink, ImageIcon } from 'lucide-react';
import { useState } from 'react';

import { MarkdownView } from '@/components/files/MarkdownView';
import { filesApi } from '@/lib/api/endpoints';
import { useMediaToken } from '@/lib/api/mediaToken';
import { cn } from '@/lib/utils/cn';
import {
  imageCountMismatch,
  parseExtractedText,
  splitImageText,
  type ParsedImage,
} from '@/lib/utils/parseExtractedText';

export function ExtractedTextView({
  fileId,
  text,
  embeddedImageCount,
  imagesSectionId,
  renderBody,
}: {
  fileId?: number;
  text: string | null;
  embeddedImageCount: number;
  imagesSectionId?: string;
  /** Render the body. Defaults to plain Markdown; the result page passes a
   *  variant whose blocks can be muted for narration. */
  renderBody?: (body: string, images: ParsedImage[]) => React.ReactNode;
}) {
  const mediaToken = useMediaToken();
  const parsed = parseExtractedText(text);
  const [bodyOpen, setBodyOpen] = useState(true);
  const [imagesOpen, setImagesOpen] = useState(true);

  // Parser found no markers but the backend counted images: render everything
  // as body and log it. Showing an empty images section would be worse — it
  // would imply the descriptions exist somewhere and we simply lost them.
  const parseFailedWithImages = embeddedImageCount > 0 && !parsed.parseOk;
  if (parseFailedWithImages && typeof console !== 'undefined') {
    console.warn(
      `[VoxMind] ${embeddedImageCount} embedded image(s) reported but no ` +
        `[Embedded image N: …] markers parsed. Rendering raw text. See brief §8.7.`,
    );
  }

  const mismatch = imageCountMismatch(parsed, embeddedImageCount);
  // The body when nothing parsed is the whole string, so no content is lost.
  const body = parsed.parseOk ? parsed.body : (text ?? '').trim();

  return (
    <div className="space-y-8">
      <section aria-labelledby="body-heading">
        <SectionHeading
          id="body-heading"
          open={bodyOpen}
          onToggle={() => setBodyOpen((v) => !v)}
        >
          Document text
        </SectionHeading>

        {bodyOpen && (
          <div className="mt-4">
            {renderBody ? (
              renderBody(body, parsed.images)
            ) : (
              <MarkdownView>{body}</MarkdownView>
            )}
          </div>
        )}
      </section>

      {/* When renderBody is not provided (standalone fallback), render images at bottom.
          When renderBody is provided, images and their visual analysis are rendered inline directly in context. */}
      {!renderBody && parsed.parseOk && parsed.images.length > 0 && (
        <section aria-labelledby="images-heading" id={imagesSectionId}>
          <SectionHeading
            id="images-heading"
            open={imagesOpen}
            onToggle={() => setImagesOpen((v) => !v)}
            count={parsed.images.length}
          >
            Images in this document
          </SectionHeading>

          {mismatch && (
            <p className="mt-2 text-caption text-muted">
              Showing {parsed.images.length} of {embeddedImageCount} images.
            </p>
          )}

          {imagesOpen && (
            // A list, so a screen reader can enumerate and skip them.
            <ul className="mt-4 grid gap-4 sm:grid-cols-2">
              {parsed.images.map((image) => {
                const { prose, imageText } = splitImageText(image.description);
                return (
                  <li key={image.index}>
                    <div className="flex h-full flex-col rounded-xl border-[1.5px] border-line bg-card p-4 shadow-xs transition-shadow hover:shadow-sm">
                      <div className="mb-3 flex items-center justify-between border-b border-line pb-2.5">
                        <span className="flex items-center gap-1.5 text-caption font-bold text-ink">
                          <ImageIcon className="size-3.5 text-blue" aria-hidden="true" />
                          Image {image.index}
                        </span>
                        <span className="rounded bg-paper-alt px-2 py-0.5 text-[10px] font-mono text-muted border border-line">
                          Visual Comparison
                        </span>
                      </div>

                      {/* Actual Rendered Image Container */}
                      {fileId && (
                        <div className="group relative mb-3 flex min-h-[160px] max-h-[300px] items-center justify-center overflow-hidden rounded-lg border border-line/80 bg-paper-alt p-2">
                          <img
                            src={filesApi.embeddedImageUrl(fileId, `img_${image.index}.png`, mediaToken)}
                            alt={`Extracted visual ${image.index}`}
                            className="h-auto max-h-[280px] w-auto max-w-full rounded object-contain transition-transform group-hover:scale-[1.02]"
                            onError={(e) => {
                              const target = e.currentTarget;
                              if (!target.dataset.triedJpeg) {
                                target.dataset.triedJpeg = 'true';
                                target.src = filesApi.embeddedImageUrl(fileId, `img_${image.index}.jpeg`, mediaToken);
                              } else if (!target.dataset.triedJpg) {
                                target.dataset.triedJpg = 'true';
                                target.src = filesApi.embeddedImageUrl(fileId, `img_${image.index}.jpg`, mediaToken);
                              }
                            }}
                          />
                          <a
                            href={filesApi.embeddedImageUrl(fileId, `img_${image.index}.png`, mediaToken)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="absolute bottom-2 right-2 flex items-center gap-1 rounded bg-ink/75 px-2 py-1 text-[10px] font-medium text-white opacity-0 backdrop-blur transition-opacity group-hover:opacity-100"
                            title="Open full size in new tab"
                          >
                            <ExternalLink className="size-3" />
                            <span>View full</span>
                          </a>
                        </div>
                      )}

                      <div className="flex-1 space-y-2">
                        <div>
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                            AI Visual Analysis:
                          </span>
                          <p className="mt-1 text-body text-ink">
                            {prose || <span className="text-muted">No description.</span>}
                          </p>
                        </div>
                        {imageText && (
                          <div className="rounded-md border border-line/70 bg-paper-alt/80 p-2 text-caption text-muted">
                            <span className="font-semibold text-ink">Text detected in image: </span>
                            “{imageText}”
                          </div>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function SectionHeading({
  id,
  open,
  onToggle,
  count,
  children,
}: {
  id: string;
  open: boolean;
  onToggle: () => void;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      data-find-ignore="true"
      onClick={onToggle}
      aria-expanded={open}
      className="flex w-full items-center gap-2 border-b-[1.5px] border-line pb-2 text-left"
    >
      <ChevronDown
        className={cn(
          'size-4 shrink-0 text-muted transition-transform duration-[240ms]',
          !open && '-rotate-90',
        )}
        aria-hidden="true"
      />
      <h2 id={id} className="flex-1 font-display text-h2 font-bold text-ink">
        {children}
      </h2>
      {count !== undefined && (
        <span className="text-caption font-semibold text-muted tabular">{count}</span>
      )}
    </button>
  );
}
