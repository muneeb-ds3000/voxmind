'use client';

/**
 * Editing the document the way a word processor does.
 *
 * The plain-text editor showed raw Markdown and asked people to type `**` around
 * words. This selects text and presses Bold instead.
 *
 * What the toolbar offers is bounded by what the format can hold: bold, italic,
 * headings, lists and tables. There is deliberately no font size or font family
 * control — Markdown has no notion of either, so those buttons would have to
 * either do nothing or invent a parallel store that the Word export, the viewer
 * and the narrator all know nothing about. Offering a control that quietly
 * discards the change is worse than not offering it.
 *
 * Markdown is still what gets stored. See `markdownHtml` for the round trip and
 * the evidence it is lossless.
 */

import {
  Bold,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Table as TableIcon,
  Undo2,
} from 'lucide-react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { htmlToMarkdown, isMeaningfullyDifferent, markdownToHtml } from '@/lib/utils/markdownHtml';
import { cn } from '@/lib/utils/cn';

export function RichEditor({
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
  // Converted once per open. The document can be tens of thousands of
  // characters, and doing this on every render would put a full parse in the
  // typing path.
  const initialHtml = useMemo(() => markdownToHtml(initialText), [initialText]);
  // What the document becomes purely by making the trip, with nobody typing.
  // The yardstick for "did anything actually change" — see `handleSave`.
  const baseline = useMemo(() => htmlToMarkdown(initialHtml), [initialHtml]);
  const [dirty, setDirty] = useState(false);

  const editor = useEditor({
    extensions: [StarterKit, TableKit.configure({ table: { resizable: true } })],
    content: initialHtml,
    // Next renders this on the server first; TipTap must not, or the two
    // disagree about the DOM and React discards the editor on hydration.
    immediatelyRender: false,
    // Without this, ProseMirror drops the whitespace-only text node between two
    // adjacent bold runs and then merges the marks, so
    // "**external fragmentation**\n**Still has:**" came back as
    // "**external fragmentationStill has:**" — two real words fused into one
    // that does not exist. A soft line break in Markdown means a space, and the
    // editor has to agree.
    parseOptions: { preserveWhitespace: true },
    editorProps: {
      attributes: {
        class: 'reading-column focus:outline-none min-h-[24rem]',
        'aria-label': 'Document text',
      },
    },
    onUpdate: () => setDirty(true),
  });

  // A document arriving after mount — a refetch, or switching modes — must
  // replace what is on screen, but only when the editor is not mid-edit.
  useEffect(() => {
    if (editor && !dirty) editor.commands.setContent(initialHtml, { emitUpdate: false });
  }, [editor, initialHtml, dirty]);

  if (!editor) return null;

  const handleSave = () => {
    const markdown = htmlToMarkdown(editor.getHTML());
    // Compared against the round-tripped ORIGINAL, not the original itself.
    //
    // The trip reformats: soft wraps close up, blocks gain blank lines, a tag
    // written as text is re-escaped. None of that is the reader's edit, but all
    // of it makes the strings differ — so comparing with the original recorded
    // an edit for merely opening the editor. That is not cosmetic: a save
    // invalidates the narration decisions cached against the text and orphans
    // every muted passage.
    //
    // Comparing like with like leaves exactly one difference: what was typed.
    if (!isMeaningfullyDifferent(baseline, markdown)) {
      onCancel();
      return;
    }
    onSave(markdown);
  };

  return (
    <div className="rounded-lg border-[1.5px] border-line">
      <Toolbar editor={editor} />
      <div className="max-h-[60vh] overflow-y-auto px-4 py-3">
        <EditorContent editor={editor} />
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t-[1.5px] border-line px-4 py-3">
        <Button size="sm" loading={saving} onClick={handleSave}>
          Save changes
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <p className="ml-auto text-caption text-muted">
          Bold, italic, headings, lists and tables are saved. Font and colour are
          not part of this format.
        </p>
      </div>
    </div>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className="flex flex-wrap items-center gap-0.5 border-b-[1.5px] border-line px-2 py-1.5"
    >
      <Tool
        label="Bold"
        active={editor.isActive('bold')}
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
        <Bold className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Italic"
        active={editor.isActive('italic')}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      >
        <Italic className="size-4" aria-hidden="true" />
      </Tool>

      <Divider />

      <Tool
        label="Heading"
        active={editor.isActive('heading', { level: 2 })}
        onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
      >
        <Heading2 className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Subheading"
        active={editor.isActive('heading', { level: 3 })}
        onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
      >
        <Heading3 className="size-4" aria-hidden="true" />
      </Tool>

      <Divider />

      <Tool
        label="Bulleted list"
        active={editor.isActive('bulletList')}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
      >
        <List className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Numbered list"
        active={editor.isActive('orderedList')}
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
      >
        <ListOrdered className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Quote"
        active={editor.isActive('blockquote')}
        onClick={() => editor.chain().focus().toggleBlockquote().run()}
      >
        <Quote className="size-4" aria-hidden="true" />
      </Tool>

      <Divider />

      <Tool
        label="Insert table"
        active={editor.isActive('table')}
        onClick={() =>
          editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
        }
      >
        <TableIcon className="size-4" aria-hidden="true" />
      </Tool>

      <Divider />

      <Tool
        label="Undo"
        disabled={!editor.can().undo()}
        onClick={() => editor.chain().focus().undo().run()}
      >
        <Undo2 className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Redo"
        disabled={!editor.can().redo()}
        onClick={() => editor.chain().focus().redo().run()}
      >
        <Redo2 className="size-4" aria-hidden="true" />
      </Tool>
    </div>
  );
}

function Tool({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={cn(
        'rounded p-1.5 text-muted transition',
        'hover:bg-paper-alt hover:text-ink',
        'focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-1 focus-visible:outline-blue',
        active && 'bg-blue-wash text-blue-ink',
        disabled && 'cursor-not-allowed opacity-40 hover:bg-transparent hover:text-muted',
      )}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />;
}
