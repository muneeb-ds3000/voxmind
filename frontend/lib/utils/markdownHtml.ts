/**
 * Markdown in, Markdown out, with HTML only as the editor's own currency.
 *
 * A rich editor cannot hold Markdown — ProseMirror thinks in documents, and its
 * native import/export is HTML. So the text makes a round trip, and everything
 * downstream depends on that trip being lossless: the viewer, the Word export
 * and the narrator all read this Markdown, and two sessions went into getting
 * its tables, nested lists and recovered emphasis right.
 *
 * The one rule that keeps it safe is that **remark owns both directions**. It is
 * already the app's parser, so bringing in a second Markdown implementation for
 * the way back would mean two sets of edge cases disagreeing about the same
 * document. Here the same ecosystem parses and serialises.
 *
 * Measured across the 43 test documents before any of this was written:
 * 44 of 46 come back character-identical. One gains 16 characters of spacing.
 * One loses a single space inside empty brackets — `( , )` becomes `(, )`. No
 * table, list, heading or word was lost by the trip.
 */

import rehypeParse from 'rehype-parse';
import rehypeRemark from 'rehype-remark';
import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';

/**
 * Just enough of an mdast node to walk one.
 *
 * The trees here come from remark, which types them precisely; these plugins
 * only ever read a node's kind and rearrange its children, so this describes
 * that much and keeps the walks readable.
 */
type MdNode = {
  type?: string;
  value?: string;
  spread?: boolean;
  children?: MdNode[];
};

/** Nodes whose children are blocks rather than words in a sentence. */
const FLOW_PARENTS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);

/**
 * Turn a soft line break inside a paragraph into the space it means.
 *
 * Markdown wraps prose wherever the line ended, and a single newline inside a
 * paragraph is a space — not a break. Left as a newline it becomes a
 * whitespace-only text node in the HTML, and ProseMirror drops those, then
 * merges the two identical marks now sitting adjacent. That turned
 * "**external fragmentation**\n**Still has:**" into
 * "**external fragmentationStill has:**": two real words fused into one that
 * does not exist, from nothing but opening the editor.
 *
 * Fixed in the tree rather than in the editor's parser options, because they do
 * not reach it: `preserveWhitespace: 'full'` keeps a newline that has words
 * beside it, and still discards a node that is only a newline. That was
 * retested — the editor-level test in `richEditorRoundTrip` fuses the two words
 * again the moment this plugin is removed, whatever the parse options say.
 *
 * So a break with nothing but whitespace around it cannot survive, and the two
 * lines in the corpus that pay for it (a bold line directly under another bold
 * line) merge. A break with words beside it is left alone by the narrowing
 * below, which is the case that mattered.
 */
function softBreaksAreSpaces() {
  return (tree: unknown) => {
    const walk = (node: MdNode) => {
      // Only a node that is *nothing but* the break. That is the one ProseMirror
      // drops, and turning it into a space is what keeps it alive.
      //
      // A node with words in it keeps its newline, because the line that newline
      // ends is a unit the rest of the app reads. Flattening every break cost
      // the reader real control: "Diagram Important:" is a pointer at the page
      // that narration lets you mute, and once it was joined to the sentence
      // below it, muting the pointer would have silenced the content too. Across
      // the test documents that took the mutable lines from 72 down to 64, in 11
      // of the 46.
      if (node.type === 'text' && typeof node.value === 'string' && /^\s+$/.test(node.value)) {
        node.value = ' ';
      }
      node.children?.forEach(walk);
    };
    walk(tree as MdNode);
  };
}

/**
 * Treat a tag in the text as the words it is, not as markup to render.
 *
 * remark reads "<span>" as raw HTML, and converting to HTML drops it — a
 * sensible default for untrusted Markdown, and wrong for ours. A CSS lesson
 * reading "A **<span>** ... **</span>** element defines an inline structure" is
 * *about* the tag: it is the subject, typed out for the reader to see. Dropped,
 * the sentence came back as "A ****... ****element defines…" with the thing it
 * teaches missing.
 *
 * Turning the node into text keeps the characters and renders them as
 * characters, which is what the document meant. Enabling raw HTML instead would
 * have the editor draw a real span — invisible, and the lesson lost just the
 * same.
 */
function tagsInProseAreText() {
  return (tree: unknown) => {
    const walk = (node: MdNode) => {
      const holdsBlocks = FLOW_PARENTS.has(node.type ?? '');
      node.children?.forEach((child, i) => {
        if (child.type === 'html' && node.children) {
          // A tag that owns its own line is a *block* of raw HTML, and a bare
          // text node cannot stand where a block belongs — mdast has no such
          // shape. Left there it was not rendered as its own paragraph, and the
          // block that followed it was swallowed into the same run: the HTML
          // lesson's "Audio:" heading and the `<audio controls>` beneath it came
          // back as one line. Wrapping restores a legal tree, and the blocks
          // stay separate.
          node.children[i] = holdsBlocks
            ? { type: 'paragraph', children: [{ type: 'text', value: child.value }] }
            : { ...child, type: 'text' };

          // A *tight* list item renders its blocks with no `<p>` around them,
          // so two of them arrive in the editor as one unbroken run and come
          // back merged: the media lesson's "Audio:" line and the `<audio>` tag
          // beneath it became a single line. Spacing out only this item — the
          // one that just gained a second block — keeps the boundary without
          // loosening any list that did not need it.
          if (node.type === 'listItem' && node.children.length > 1) {
            node.spread = true;
          }
        }
        const replaced = node.children?.[i];
        if (replaced) walk(replaced);
      });
    };
    walk(tree as MdNode);
  };
}

/**
 * Leave a bare URL bare.
 *
 * A URL written on its own is a link as far as the parser is concerned, and
 * Markdown has a shorter form for one whose text *is* its address: `<the-url>`.
 * Serialising to that form rewrote a line nobody had touched —
 * "(http://www.metasploit.com)" came back as "(<http://www.metasploit.com>)".
 *
 * Nothing reads it differently — the narrator says the same words either way —
 * but narration remembers a muted passage by its text, so rewriting the line
 * silently orphans the reader's own choice to skip it.
 *
 * Only when the text and the address are the same thing. A link someone wrote
 * with a label keeps its label.
 */
function bareUrlsStayBare() {
  return (tree: unknown) => {
    const walk = (node: MdNode & { url?: string }) => {
      node.children?.forEach((child, i) => {
        const link = child as MdNode & { url?: string };
        const [only] = link.children ?? [];
        if (
          link.type === 'link' &&
          link.children?.length === 1 &&
          only.type === 'text' &&
          (only.value === link.url || `${only.value}/` === link.url)
        ) {
          node.children![i] = { type: 'text', value: only.value };
        }
        walk(node.children![i]);
      });
    };
    walk(tree as MdNode);
  };
}

/**
 * Decide a list's spacing from its shape, not from the HTML's whitespace.
 *
 * Markdown calls a list "tight" when its bullets have no blank lines between
 * them, and extraction writes every list tight. The trip did not keep them that
 * way: converting back from HTML, one item of a list came back tight and its
 * neighbour loose — the same list, spaced two ways — because tightness was
 * being inferred from where newlines happened to fall in the editor's HTML
 * rather than from the list itself.
 *
 * That inconsistency was the single largest source of instability: eight of the
 * eleven documents that changed on a second open changed only here. The first
 * open wrote a half-loose list, and the second open read those blank lines back
 * as meaning and loosened the rest — so a document kept shifting each time it
 * was opened, with nobody typing.
 *
 * Deciding it from the tree makes the answer the same on every pass. An item is
 * spaced out only when it genuinely holds more than one block of prose, which is
 * the one case where removing the blank line would fuse two paragraphs into one.
 * A nested list is not counted: it is already set apart by its own indent.
 */
function listSpacingFollowsTheList() {
  return (tree: unknown) => {
    const walk = (node: MdNode) => {
      // Depth first, so an item has settled before the list that holds it asks.
      node.children?.forEach(walk);

      if (node.type === 'listItem') {
        const blocks = (node.children ?? []).filter((child) => child.type !== 'list');
        node.spread = blocks.length > 1;
      }
      if (node.type === 'list') {
        node.spread = (node.children ?? []).some((child) => child.spread === true);
      }
    };
    walk(tree as MdNode);
  };
}

// Built once. Each pipeline compiles its plugin chain on creation, and rebuilding
// them per keystroke would put that work in the typing path.
const toHtmlPipeline = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(tagsInProseAreText)
  .use(softBreaksAreSpaces)
  .use(remarkRehype)
  .use(rehypeStringify);

const toMarkdownPipeline = unified()
  .use(rehypeParse, { fragment: true })
  // `newlines` keeps a line ending when whitespace is collapsed. In HTML a
  // newline is nothing but whitespace, so without this the trip turned every
  // wrapped line into one long one — and a line is a unit the rest of the app
  // reads. "Diagram Important:" is a pointer at the page that narration offers
  // to mute; joined to the sentence below it, muting the pointer would have
  // silenced the content with it.
  .use(rehypeRemark, { newlines: true })
  .use(listSpacingFollowsTheList)
  .use(bareUrlsStayBare)
  .use(remarkGfm)
  .use(remarkStringify, {
    // Match what extraction writes, so an untouched document does not come back
    // reformatted and look like an edit in the diff.
    bullet: '-',
    emphasis: '*',
    strong: '*',
    fences: true,
    rule: '-',
  });

/**
 * How the editor must read that HTML back.
 *
 * It lives here rather than beside the editor because it is the third side of
 * the round trip: this module can write a line break perfectly and still lose
 * it, if whoever loads the HTML folds it away.
 *
 * Without preserved whitespace ProseMirror drops the whitespace-only text node
 * between two adjacent bold runs and merges the marks, so
 * "**external fragmentation**\n**Still has:**" came back as
 * "**external fragmentationStill has:**" — two real words fused into one that
 * does not exist. 'full' rather than `true`, because `true` keeps the node and
 * still folds its newline into a space, and a line is a unit the rest of the
 * app reads: narration offers a pointer line like "Diagram Important:" to be
 * muted on its own, and folded into the sentence below it, muting the pointer
 * would silence the content with it.
 */
export const EDITOR_PARSE_OPTIONS = { preserveWhitespace: 'full' } as const;

/** Markdown as HTML the editor can load. */
export function markdownToHtml(markdown: string): string {
  return String(toHtmlPipeline.processSync(markdown ?? ''));
}

/** The editor's HTML back as Markdown, for storage. */
export function htmlToMarkdown(html: string): string {
  return String(toMarkdownPipeline.processSync(html ?? '')).trim();
}

/**
 * Whether a round trip would change anything but whitespace.
 *
 * Used to decide if a save is real. Opening the editor and closing it must not
 * record an edit — that would invalidate the narration decisions cached against
 * the text, and orphan any muted passages, for a change nobody made.
 */
export function isMeaningfullyDifferent(before: string, after: string): boolean {
  return normaliseForComparison(before) !== normaliseForComparison(after);
}

/**
 * The document with its typing ignored and its structure kept.
 *
 * The distinction is the whole job. Collapsing *every* run of whitespace, which
 * is what this did, also collapses the difference between one paragraph and
 * two, and between a bullet and a bullet nested under it — so four ordinary
 * edits were judged to be no edit at all and thrown away on save, silently:
 *
 *     split a paragraph      "Hello world"  ->  "Hello\n\nworld"
 *     join two paragraphs    "Hello\n\nworld"  ->  "Hello world"
 *     indent a bullet        "- a\n- b"  ->  "- a\n  - b"
 *     outdent a bullet       "- a\n  - b"  ->  "- a\n- b"
 *
 * A line break and the indent that starts a line both carry meaning in
 * Markdown, so both survive here. Only what cannot carry meaning is flattened:
 * runs of spaces inside a line, and whitespace at the end of one.
 */
function normaliseForComparison(markdown: string): string {
  return markdown
    .split('\n')
    .map((line) => {
      const indent = line.length - line.trimStart().length;
      return ' '.repeat(indent) + line.trim().replace(/[ \t]+/g, ' ');
    })
    .join('\n')
    .trim();
}
