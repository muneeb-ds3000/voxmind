'use client';

/**
 * Edit the text yourself, rather than asking the model to.
 *
 * Markdown in a textarea with a small toolbar, deliberately, rather than a
 * rich-text editor. Everything downstream reads Markdown — the speech layer
 * strips it, the Word export maps `##` to real headings and `|` to real tables,
 * the viewer renders it — so an editor emitting HTML would break all three and
 * need a lossy conversion in both directions.
 *
 * "Font size" is therefore expressed as heading level, which is the honest
 * mapping: the export decides what a heading looks like, and a heading survives
 * into audio as a pause where an arbitrary point size would survive as nothing.
 */

import { Bold, Heading2, Italic, List, X } from 'lucide-react';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils/cn';

type Wrap = { before: string; after: string };
type LinePrefix = { prefix: string };
type Action = Wrap | LinePrefix;

const isWrap = (action: Action): action is Wrap => 'before' in action;

const TOOLS: { label: string; icon: typeof Bold; title: string; action: Action }[] = [
  { label: 'Bold', icon: Bold, title: 'Bold', action: { before: '**', after: '**' } },
  { label: 'Italic', icon: Italic, title: 'Italic', action: { before: '*', after: '*' } },
  { label: 'Heading', icon: Heading2, title: 'Heading', action: { prefix: '## ' } },
  { label: 'Bullet', icon: List, title: 'Bullet list', action: { prefix: '- ' } },
];

export function ContentEditor({
  initialText,
  saving,
  onSave,
  onCancel,
}: {
  initialText: string;
  saving: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  // `initialText` seeds the state once. Reopening on a different mode, or after
  // a refinement changed the text, is handled by the caller passing a `key` so
  // this remounts — rather than an effect syncing state, which triggers a
  // cascading render and would also discard in-progress typing.
  const [text, setText] = useState(initialText);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  const apply = (action: Action) => {
    const area = areaRef.current;
    if (!area) return;
    const { selectionStart: start, selectionEnd: end } = area;
    const selected = text.slice(start, end);

    let next: string;
    let caret: number;
    if (isWrap(action)) {
      next = text.slice(0, start) + action.before + selected + action.after + text.slice(end);
      caret = end + action.before.length + action.after.length;
    } else {
      // Line prefixes apply to the start of every selected line, so selecting
      // three lines and pressing Bullet makes three bullets.
      const lineStart = text.lastIndexOf('\n', start - 1) + 1;
      const head = text.slice(0, lineStart);
      const body = text.slice(lineStart, end || start);
      const prefixed = body
        .split('\n')
        .map((line) => (line.startsWith(action.prefix) ? line : action.prefix + line))
        .join('\n');
      next = head + prefixed + text.slice(end || start);
      caret = head.length + prefixed.length;
    }

    setText(next);
    requestAnimationFrame(() => {
      area.focus();
      area.setSelectionRange(caret, caret);
    });
  };

  const dirty = text.trim() !== initialText.trim();

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5 border-b-[1.5px] border-line pb-2">
        {TOOLS.map(({ label, icon: Icon, title, action }) => (
          <button
            key={label}
            type="button"
            title={title}
            aria-label={title}
            onClick={() => apply(action)}
            className={cn(
              'flex size-8 items-center justify-center rounded-md text-muted',
              'transition-colors hover:bg-paper-alt hover:text-ink',
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
          </button>
        ))}
        <p className="ml-1 text-caption text-muted">
          Markdown — headings, bold, and bullets carry through to audio and Word.
        </p>
      </div>

      <textarea
        ref={areaRef}
        value={text}
        onChange={(event) => setText(event.target.value)}
        spellCheck
        className={cn(
          'min-h-[24rem] w-full resize-y rounded-md border-[1.5px] border-line bg-card p-4',
          'font-mono text-body leading-relaxed text-ink',
          'focus:border-blue focus:outline-none',
        )}
      />

      <div className="flex items-center gap-2">
        <Button
          size="sm"
          loading={saving}
          disabled={!dirty || !text.trim()}
          onClick={() => onSave(text)}
        >
          Save changes
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={onCancel}
          leadingIcon={<X className="size-4" aria-hidden="true" />}
        >
          Cancel
        </Button>
        {dirty && (
          <p className="text-caption text-muted">
            Saving replaces the current version. Existing audio will need
            regenerating.
          </p>
        )}
      </div>
    </div>
  );
}
