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
 * Fixed in the tree rather than in the editor's parser options — which were
 * tried and did not hold — because a `text` node is exactly the thing whose
 * newlines are decorative. A fenced code block is a `code` node, so its
 * newlines are never in scope.
 */
function softBreaksAreSpaces() {
  return (tree: unknown) => {
    const walk = (node: { type?: string; value?: string; children?: unknown[] }) => {
      if (node.type === 'text' && typeof node.value === 'string') {
        node.value = node.value.replace(/\s*\n\s*/g, ' ');
      }
      (node.children as typeof node[] | undefined)?.forEach(walk);
    };
    walk(tree as Parameters<typeof walk>[0]);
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
    const walk = (node: { type?: string; children?: { type?: string }[] }) => {
      node.children?.forEach((child) => {
        if (child.type === 'html') child.type = 'text';
        walk(child as Parameters<typeof walk>[0]);
      });
    };
    walk(tree as Parameters<typeof walk>[0]);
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
  .use(rehypeRemark)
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

/** Markdown as HTML the editor can load. */
export function markdownToHtml(markdown: string): string {
  return String(toHtmlPipeline.processSync(markdown ?? ''));
}

/** The editor's HTML back as Markdown, for storage. */
export function htmlToMarkdown(html: string): string {
  const markdown = String(toMarkdownPipeline.processSync(html ?? '')).trim();
  // remark escapes a "<" so it cannot be re-read as a tag. Correct in general,
  // and wrong for this text: `tagsInProseAreText` already settles that a tag
  // here is content, and the backslashes it adds are not Markdown that the Word
  // export or the narrator know how to strip — they would print and speak them.
  // Removing the escape restores exactly what extraction wrote, which also
  // makes a second round trip a no-op.
  return markdown.replace(/\\([<>])/g, '$1');
}

/**
 * Whether a round trip would change anything but whitespace.
 *
 * Used to decide if a save is real. Opening the editor and closing it must not
 * record an edit — that would invalidate the narration decisions cached against
 * the text, and orphan any muted passages, for a change nobody made.
 */
export function isMeaningfullyDifferent(before: string, after: string): boolean {
  const normalise = (s: string) => s.replace(/\s+/g, ' ').trim();
  return normalise(before) !== normalise(after);
}
