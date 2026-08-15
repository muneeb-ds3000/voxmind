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
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import {
  EDITOR_PARSE_OPTIONS,
  htmlToMarkdown,
  isMeaningfullyDifferent,
  markdownToHtml,
} from '@/lib/utils/markdownHtml';
import { cn } from '@/lib/utils/cn';

export function RichEditor({
  initialText,
  saving,
  onSave,
  onCancel,
  onDirtyChange,
}: {
  initialText: string;
  saving: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
  /**
   * Whether anything has been typed that a save would keep.
   *
   * Reported upward because the ways *out* of editing do not live here: the
   * Edit button that closes the panel and the tabs that switch mode are the
   * page's, and both of them threw typed work away without asking.
   */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  // Converted once per open. The document can be tens of thousands of
  // characters, and doing this on every render would put a full parse in the
  // typing path.
  const initialHtml = useMemo(() => markdownToHtml(initialText), [initialText]);
  const [dirty, setDirty] = useState(false);

  /**
   * What the document becomes by being opened, with nobody typing.
   *
   * The yardstick for "did anything actually change" — see `handleSave`. Read
   * back out of the editor rather than computed beside it, because the editor
   * is part of the trip: it parses that HTML into a document of its own and
   * serialises it again, and only a baseline that has been through the same
   * journey can be compared with a save closely enough to notice an indent.
   */
  const baseline = useRef(htmlToMarkdown(initialHtml));

  const editor = useEditor({
    extensions: [StarterKit, TableKit.configure({ table: { resizable: true } })],
    content: initialHtml,
    // Next renders this on the server first; TipTap must not, or the two
    // disagree about the DOM and React discards the editor on hydration.
    immediatelyRender: false,
    parseOptions: EDITOR_PARSE_OPTIONS,
    editorProps: {
      attributes: {
        // `rich-editor` carries the typography. ProseMirror builds these
        // elements itself, so a class on the container is the only way to reach
        // them — see the block of the same name in globals.css.
        class: 'reading-column rich-editor focus:outline-none min-h-[24rem]',
        'aria-label': 'Document text',
      },
    },
    onUpdate: () => setDirty(true),
  });

  // A document arriving after mount — a refetch, or switching modes — must
  // replace what is on screen, but only when the editor is not mid-edit.
  //
  // `setContent` defaults its parse options to `{}` rather than inheriting the
  // editor's, so leaving them out here quietly re-parsed the whole document
  // without them — undoing, one tick after mount, the very setting the editor
  // was created with.
  useEffect(() => {
    if (editor && !dirty) {
      editor.commands.setContent(initialHtml, { emitUpdate: false, parseOptions: EDITOR_PARSE_OPTIONS });
      baseline.current = htmlToMarkdown(editor.getHTML());
    }
  }, [editor, initialHtml, dirty]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // Closing the tab or reloading is the one exit the app cannot intercept, so
  // it asks the browser to. Only while there is something to lose.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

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
    if (!isMeaningfullyDifferent(baseline.current, markdown)) {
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

/**
 * The modifier this keyboard actually has.
 *
 * Every button below is also a keystroke, and a tooltip that names the wrong
 * key is worse than one that names none. Read at render rather than at module
 * load because the toolbar only ever renders on the client — the editor is null
 * until it mounts.
 */
function modifierKey(): string {
  if (typeof navigator === 'undefined') return 'Ctrl';
  return /Mac|iPhone|iPad|iPod/.test(navigator.userAgent) ? '⌘' : 'Ctrl';
}

function Toolbar({ editor }: { editor: Editor }) {
  const mod = modifierKey();

  // Asking the editor directly — `editor.isActive('bold')` in the middle of
  // render — reads whatever was true when React last drew this component, and
  // React is not told when the cursor moves. `useEditor` does not re-render on
  // a transaction (that default keeps typing cheap), so the toolbar was frozen:
  // put the cursor inside a bold word and the Bold button stayed unlit, insert
  // a table and the table controls never appeared.
  //
  // `useEditorState` subscribes to exactly these flags. The toolbar re-renders
  // when one of them changes and at no other time, so the typing path stays as
  // light as it was — and, unlike re-rendering on every transaction, the
  // document itself is never redrawn for a cursor move.
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      heading: e.isActive('heading', { level: 2 }),
      subheading: e.isActive('heading', { level: 3 }),
      bulletList: e.isActive('bulletList'),
      orderedList: e.isActive('orderedList'),
      blockquote: e.isActive('blockquote'),
      inTable: e.isActive('table'),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });

  const inTable = state.inTable;

  return (
    <div className="border-b-[1.5px] border-line">
      <div
        role="toolbar"
        aria-label="Formatting"
        className="flex flex-wrap items-center gap-0.5 px-2 py-1.5"
      >
        <Tool
          label="Bold"
          shortcut={`${mod}+B`}
          active={state.bold}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold className="size-4" aria-hidden="true" />
        </Tool>
        <Tool
          label="Italic"
          shortcut={`${mod}+I`}
          active={state.italic}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic className="size-4" aria-hidden="true" />
        </Tool>

        <Divider />

        <Tool
          label="Heading"
          shortcut={`${mod}+Alt+2`}
          active={state.heading}
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          <Heading2 className="size-4" aria-hidden="true" />
        </Tool>
        <Tool
          label="Subheading"
          shortcut={`${mod}+Alt+3`}
          active={state.subheading}
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
        >
          <Heading3 className="size-4" aria-hidden="true" />
        </Tool>

        <Divider />

        <Tool
          label="Bulleted list"
          shortcut={`${mod}+Shift+8`}
          active={state.bulletList}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List className="size-4" aria-hidden="true" />
        </Tool>
        <Tool
          label="Numbered list"
          shortcut={`${mod}+Shift+7`}
          active={state.orderedList}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered className="size-4" aria-hidden="true" />
        </Tool>
        <Tool
          label="Quote"
          shortcut={`${mod}+Shift+B`}
          active={state.blockquote}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
        >
          <Quote className="size-4" aria-hidden="true" />
        </Tool>

        <Divider />

        <Tool
          label="Insert table"
          active={inTable}
          onClick={() =>
            editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          }
        >
          <TableIcon className="size-4" aria-hidden="true" />
        </Tool>

        <Divider />

        <Tool
          label="Undo"
          shortcut={`${mod}+Z`}
          disabled={!state.canUndo}
          onClick={() => editor.chain().focus().undo().run()}
        >
          <Undo2 className="size-4" aria-hidden="true" />
        </Tool>
        <Tool
          label="Redo"
          shortcut={`${mod}+Y`}
          disabled={!state.canRedo}
          onClick={() => editor.chain().focus().redo().run()}
        >
          <Redo2 className="size-4" aria-hidden="true" />
        </Tool>
      </div>

      {inTable && <TableTools editor={editor} />}
    </div>
  );
}

/**
 * Table controls, shown only with the cursor inside a table.
 *
 * Inserting a table was previously the only thing offered, which left no way to
 * add the fourth row or take back a column — a table you could create and then
 * not fix. These are in their own bar rather than the main one because they are
 * meaningless anywhere else, and the toolbar is already at its width.
 *
 * Merging cells and removing the header row are deliberately absent, for the
 * same reason there is no font size control: a Markdown table has exactly one
 * header row and no spans, so those buttons could only discard the change on
 * the way to storage.
 *
 * Worded rather than drawn. "Add a row above" and "delete this column" have no
 * icon a reader can be expected to know, and guessing wrong here rearranges
 * their table.
 */
function TableTools({ editor }: { editor: Editor }) {
  // Subscribed for the same reason the toolbar above is: whether a column can
  // be deleted depends on where the cursor is, and a button that greys out only
  // when something else happens to redraw it is worse than one that never does.
  const can = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      rowBefore: e.can().addRowBefore(),
      rowAfter: e.can().addRowAfter(),
      columnBefore: e.can().addColumnBefore(),
      columnAfter: e.can().addColumnAfter(),
      deleteRow: e.can().deleteRow(),
      deleteColumn: e.can().deleteColumn(),
      deleteTable: e.can().deleteTable(),
    }),
  });

  const actions: { label: string; run: () => void; can: boolean; danger?: boolean }[] = [
    {
      label: 'Row above',
      run: () => editor.chain().focus().addRowBefore().run(),
      can: can.rowBefore,
    },
    {
      label: 'Row below',
      run: () => editor.chain().focus().addRowAfter().run(),
      can: can.rowAfter,
    },
    {
      label: 'Column left',
      run: () => editor.chain().focus().addColumnBefore().run(),
      can: can.columnBefore,
    },
    {
      label: 'Column right',
      run: () => editor.chain().focus().addColumnAfter().run(),
      can: can.columnAfter,
    },
    {
      label: 'Delete row',
      run: () => editor.chain().focus().deleteRow().run(),
      can: can.deleteRow,
      danger: true,
    },
    {
      label: 'Delete column',
      run: () => editor.chain().focus().deleteColumn().run(),
      can: can.deleteColumn,
      danger: true,
    },
    {
      label: 'Delete table',
      run: () => editor.chain().focus().deleteTable().run(),
      can: can.deleteTable,
      danger: true,
    },
  ];

  return (
    <div
      role="toolbar"
      aria-label="Table"
      className="flex flex-wrap items-center gap-1 border-t-[1.5px] border-line bg-paper-alt px-2 py-1.5"
    >
      <span className="mr-1 inline-flex items-center gap-1 text-caption font-medium text-muted">
        <TableIcon className="size-3.5" aria-hidden="true" />
        Table
      </span>
      {actions.map(({ label, run, can, danger }) => (
        <button
          key={label}
          type="button"
          onClick={run}
          disabled={!can}
          className={cn(
            'rounded px-2 py-1 text-caption font-medium transition',
            'focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-1 focus-visible:outline-blue',
            danger
              ? 'text-coral-ink hover:bg-coral-wash'
              : 'text-muted hover:bg-card hover:text-ink',
            !can && 'cursor-not-allowed opacity-40 hover:bg-transparent',
          )}
        >
          {label}
        </button>
      ))}
      <span className="ml-auto hidden text-caption text-muted sm:block">
        Tab moves between cells
      </span>
    </div>
  );
}

function Tool({
  label,
  shortcut,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  /**
   * The keystroke that does the same thing.
   *
   * Every one of these already worked — they come with the editor — but the
   * toolbar never said so, so the only way to discover Bold was Ctrl+B was to
   * guess. Named in the tooltip for sighted users and in `aria-keyshortcuts`,
   * which is the attribute a screen reader reads out for exactly this.
   */
  shortcut?: string;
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
      aria-keyshortcuts={shortcut}
      title={shortcut ? `${label} (${shortcut})` : label}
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
