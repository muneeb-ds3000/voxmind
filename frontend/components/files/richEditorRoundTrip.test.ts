/**
 * @vitest-environment happy-dom
 *
 * The trip as the editor actually makes it.
 *
 * `markdownHtml`'s own tests go Markdown → HTML → Markdown and never build an
 * editor, so they skip the one step that has broken twice: ProseMirror reading
 * that HTML into a document and writing it back out. Both regressions lived
 * exactly there and both were invisible to those tests —
 *
 *   - two bold runs split across a line fused into one word that does not exist,
 *     because ProseMirror discards a whitespace-only text node and then merges
 *     the marks now sitting adjacent;
 *   - and the fix for it was silently undone a tick after mount, because
 *     `setContent` defaults its parse options to `{}` instead of inheriting the
 *     editor's.
 *
 * So this mounts a real editor with the real extensions and the real options,
 * and asserts on what comes back out of it.
 */

import StarterKit from '@tiptap/starter-kit';
import { Editor } from '@tiptap/core';
import { TableKit } from '@tiptap/extension-table';
import { afterEach, describe, expect, it } from 'vitest';

// Relative, not `@/` — vitest runs without Next's path aliases.
import {
  EDITOR_PARSE_OPTIONS,
  htmlToMarkdown,
  isMeaningfullyDifferent,
  markdownToHtml,
} from '../../lib/utils/markdownHtml';

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
});

function open(markdown: string): Editor {
  editor = new Editor({
    element: document.createElement('div'),
    extensions: [StarterKit, TableKit.configure({ table: { resizable: true } })],
    content: markdownToHtml(markdown),
    parseOptions: EDITOR_PARSE_OPTIONS,
  });
  return editor;
}

/** Open the document in an editor and save it again, touching nothing. */
function throughTheEditor(markdown: string): string {
  return htmlToMarkdown(open(markdown).getHTML());
}

const TABLE = ['| Type | Covers |', '| --- | --- |', '| Fire | Property |', ''].join('\n');

/** The rows of a Markdown table, delimiter row included. */
const tableRows = (markdown: string) =>
  markdown.split('\n').filter((l) => l.trim().startsWith('|'));

/** How many columns a pipe row declares. */
const columns = (row: string) => row.split('|').slice(1, -1).length;

describe('the editor gives back the document it was given', () => {
  it('never fuses two bold runs split across a line', () => {
    const out = throughTheEditor('**external fragmentation**\n**Still has:**');

    expect(out).not.toContain('fragmentationStill');
    expect(out).toContain('external fragmentation');
    expect(out).toContain('Still has:');
  });

  it('keeps a pointer line on its own line', () => {
    // Narration offers this line to be muted by itself. Folded into the
    // sentence below it, muting the pointer would silence the content too.
    const out = throughTheEditor('Diagram Important:\nProducer and consumer share a buffer.');

    expect(out.split('\n')[0]).toBe('Diagram Important:');
  });

  it('keeps the line even when the break is all there is between two marks', () => {
    // The hard case: between "**a**" and "**b**" the whole text node is the
    // newline, and ProseMirror discards a whitespace-only node whatever the
    // parse options say. Making it a space stopped the words fusing and lost
    // the line; making it a `<br>` keeps both, because an element is not
    // whitespace and survives the trip.
    const out = throughTheEditor('- **Smallest storage unit**\n**Diagram Required in Exam:**');

    expect(out).not.toContain('unitDiagram');
    expect(out).toContain('Smallest storage unit');
    // Still two lines, not one sentence.
    expect(out.split('\n').length).toBeGreaterThan(1);
    expect(out).toMatch(/\*\*Diagram Required in Exam:\*\*/);
  });

  it('keeps headings, lists, emphasis and tables', () => {
    const document = [
      '## Sectors',
      '',
      '- Subdivisions of tracks',
      '  - **Smallest storage unit**',
      '',
      '| Producer | Consumer |',
      '| --- | --- |',
      '| repeat | while |',
      '',
      'A closing *thought*.',
      '',
    ].join('\n');

    const out = throughTheEditor(document);

    expect(out).toContain('## Sectors');
    expect(out).toContain('- Subdivisions of tracks');
    expect(out).toMatch(/\n\s+- \*\*Smallest storage unit\*\*/);
    expect(out).toContain('| Producer | Consumer |');
    expect(out).toMatch(/\*thought\*/);
  });

  it('keeps the table valid when a column is added', () => {
    // The delimiter row is what makes a Markdown table a table. Add a column
    // and leave that row behind and every consumer — the viewer, the Word
    // export, the narrator's grid detection — stops seeing a table at all.
    const ed = open(TABLE);
    ed.chain().focus().addColumnAfter().run();
    const rows = tableRows(htmlToMarkdown(ed.getHTML()));

    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.every((r) => columns(r) === 3)).toBe(true);
  });

  it('keeps the table valid when a row is added', () => {
    const ed = open(TABLE);
    ed.chain().focus().addRowAfter().run();
    const rows = tableRows(htmlToMarkdown(ed.getHTML()));

    expect(rows.length).toBe(4);
    expect(rows.every((r) => columns(r) === 2)).toBe(true);
  });

  it('keeps the table valid when a column is deleted', () => {
    const ed = open(TABLE);
    ed.chain().focus().deleteColumn().run();
    const rows = tableRows(htmlToMarkdown(ed.getHTML()));

    expect(rows.every((r) => columns(r) === 1)).toBe(true);
  });

  describe('the two table controls that are deliberately absent', () => {
    // Both of these exist in the editor's own extension and are easy to add to
    // the toolbar. These tests are here so that whoever is tempted sees the
    // price first: Markdown has no way to write either down, and the cost does
    // not land on the formatting — it lands on the words.

    it('merging cells would fuse the words in them', () => {
      const ed = open(TABLE);
      const cells: number[] = [];
      ed.state.doc.descendants((node, pos) => {
        if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') cells.push(pos);
      });
      ed.commands.setCellSelection({ anchorCell: cells[2], headCell: cells[3] });
      ed.chain().mergeCells().run();

      // A merged cell is a colspan, which Markdown cannot express. Both cells'
      // text ends up in one, run together, and the neighbour is left blank.
      expect(htmlToMarkdown(ed.getHTML())).toContain('FireProperty');
    });

    it('turning the header row off would blank it, not remove it', () => {
      const ed = open(TABLE);
      ed.chain().focus().toggleHeaderRow().run();
      const rows = tableRows(htmlToMarkdown(ed.getHTML()));

      // A GFM table has exactly one header row and no way to say "none", so the
      // headings are pushed into the body and an empty row takes their place.
      expect(rows[0].replace(/[|\s]/g, '')).toBe('');
      expect(rows.some((r) => r.includes('Type'))).toBe(true);
    });
  });

  it('removes the table completely when asked', () => {
    const ed = open(TABLE);
    ed.chain().focus().deleteTable().run();

    expect(tableRows(htmlToMarkdown(ed.getHTML()))).toHaveLength(0);
  });

  it('leaves an edited table stable on the next open', () => {
    const ed = open(TABLE);
    ed.chain().focus().addColumnAfter().addRowAfter().run();
    const once = htmlToMarkdown(ed.getHTML());

    expect(throughTheEditor(once)).toBe(once);
  });

  it('applies formatting from the keyboard, not only the toolbar', () => {
    // The toolbar advertises these keystrokes in its tooltips, so they have to
    // be real. They come from the editor's own extensions rather than from any
    // code here — which is exactly why they are worth pinning: nothing in this
    // repository would fail if a future upgrade dropped them.
    const ed = open('Some plain words.');
    ed.commands.selectAll();

    ed.view.dom.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }),
    );

    expect(ed.isActive('bold')).toBe(true);
    expect(htmlToMarkdown(ed.getHTML())).toContain('**Some plain words.**');
  });

  it('opening it and saving is still not an edit, compared strictly', () => {
    // The comparison had to get stricter to notice an indent, so the thing it
    // must NOT start noticing is the editor's own reserialisation. Baseline and
    // save both come from the editor here, which is the point.
    const document = [
      '## Sectors',
      '',
      'A wrapped sentence that the trip',
      'will close up into one line.',
      '',
      '- Subdivisions of tracks',
      '  - **Smallest storage unit**',
      '',
    ].join('\n');

    const ed = open(document);
    const baseline = htmlToMarkdown(ed.getHTML());

    expect(isMeaningfullyDifferent(baseline, htmlToMarkdown(ed.getHTML()))).toBe(false);
  });

  it('notices a bullet being nested, through the editor', () => {
    const ed = open('- alpha\n- beta\n');
    const baseline = htmlToMarkdown(ed.getHTML());

    // What the Tab key does inside a list: nest this item under the one above.
    // The caret has to be in the second item for that to mean anything.
    ed.commands.setTextSelection(ed.state.doc.content.size - 4);
    ed.chain().focus().sinkListItem('listItem').run();
    expect(htmlToMarkdown(ed.getHTML())).toContain('  - beta');

    expect(isMeaningfullyDifferent(baseline, htmlToMarkdown(ed.getHTML()))).toBe(true);
  });

  it('is unchanged by opening it a second time', () => {
    const document = [
      '## Semantic HTML',
      '',
      '- **Old way**',
      '  - Everything was a div',
      '',
      'Diagram Important:',
      'Producer and consumer share a buffer.',
      '',
      '(http://www.metasploit.com)',
      '',
    ].join('\n');

    const once = throughTheEditor(document);
    expect(throughTheEditor(once)).toBe(once);
  });

  it('preserves inline code, fenced code blocks, horizontal rules, and strikethrough', () => {
    const ed = open('Use `malloc()` carefully.\n\n```python\ndef f(x):\n    return x + 1\n```\n\n---\n\nOld text');
    ed.commands.selectAll();
    // Apply strikethrough on last block via StarterKit Strike extension (<s>)
    ed.commands.setTextSelection({
      from: ed.state.doc.content.size - 9,
      to: ed.state.doc.content.size - 1,
    });
    ed.chain().focus().toggleStrike().run();

    const out = htmlToMarkdown(ed.getHTML());
    expect(out).toContain('`malloc()`');
    expect(out).toContain('```python');
    expect(out).toContain('def f(x):');
    expect(out).toContain('---');
    expect(out).toContain('~~Old text~~');
  });
});
