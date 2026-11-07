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

import { ChevronDown, ImageIcon } from 'lucide-react';
import { useState } from 'react';

import { MarkdownView } from '@/components/files/MarkdownView';
import { cn } from '@/lib/utils/cn';
import {
  imageCountMismatch,
  parseExtractedText,
  splitImageText,
  type ParsedImage,
} from '@/lib/utils/parseExtractedText';

export function ExtractedTextView({
  text,
  embeddedImageCount,
  imagesSectionId,
  renderBody,
}: {
  text: string | null;
  embeddedImageCount: number;
  imagesSectionId?: string;
  /** Render the body. Defaults to plain Markdown; the result page passes a
   *  variant whose blocks can be muted for narration. */
  renderBody?: (body: string, images: ParsedImage[]) => React.ReactNode;
}) {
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

      {parsed.parseOk && (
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
            <ul className="mt-4 grid gap-3 sm:grid-cols-2">
              {parsed.images.map((image) => {
                const { prose, imageText } = splitImageText(image.description);
                return (
                  <li key={image.index}>
                    <div className="h-full rounded-lg border-[1.5px] border-line bg-paper-alt p-4">
                      <p className="flex items-center gap-1.5 text-caption font-semibold text-muted">
                        <ImageIcon className="size-3.5" aria-hidden="true" />
                        Image {image.index}
                      </p>
                      <p className="mt-2 text-body text-ink">
                        {prose || <span className="text-muted">No description.</span>}
                      </p>
                      {imageText && (
                        // The most useful line for an accessibility user, so it
                        // gets its own label rather than being buried in prose.
                        <p className="mt-2 border-t-[1.5px] border-line pt-2 text-caption text-muted">
                          <span className="font-semibold">Text in this image: </span>
                          “{imageText}”
                        </p>
                      )}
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
