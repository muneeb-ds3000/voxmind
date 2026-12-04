/**
 * Parser tests — the exact cases §8.7 requires, plus the mismatch path Q6
 * showed is a normal occurrence rather than an edge case.
 */

import { describe, expect, it } from 'vitest';

import {
  computeInlineImagePlacements,
  escapeRawHtmlTags,
  imageCountMismatch,
  parseExtractedText,
  splitImageText,
} from './parseExtractedText';

describe('parseExtractedText', () => {
  it('returns empty for null or empty text', () => {
    expect(parseExtractedText(null)).toEqual({
      body: '',
      images: [],
      parseOk: false,
    });
    expect(parseExtractedText('')).toEqual({
      body: '',
      images: [],
      parseOk: false,
    });
  });

  it('treats a document with zero images as all body', () => {
    const result = parseExtractedText('Backpropagation is the algorithm that…');
    expect(result.body).toBe('Backpropagation is the algorithm that…');
    expect(result.images).toEqual([]);
    expect(result.parseOk).toBe(false);
  });

  it('separates a single image from the body', () => {
    const result = parseExtractedText(
      'Document text here.\n\n[Embedded image 1: A red icon.]',
    );
    expect(result.body).toBe('Document text here.');
    expect(result.images).toEqual([{ index: 1, description: 'A red icon.' }]);
    expect(result.parseOk).toBe(true);
  });

  it('separates ten images and preserves their backend numbering', () => {
    const blocks = Array.from(
      { length: 10 },
      (_, i) => `[Embedded image ${i + 1}: Figure ${i + 1}.]`,
    ).join('\n\n');
    const result = parseExtractedText(`Body.\n\n${blocks}`);

    expect(result.images).toHaveLength(10);
    expect(result.images.map((img) => img.index)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(result.images[9].description).toBe('Figure 10.');
    expect(result.body).toBe('Body.');
  });

  it('keeps a `]` that belongs to the description', () => {
    // Only ONE trailing bracket is the marker's closer. A greedy strip would
    // silently eat a character the description needs.
    const result = parseExtractedText(
      'Body.\n\n[Embedded image 1: An array written as [1, 2, 3].]',
    );
    expect(result.images[0].description).toBe('An array written as [1, 2, 3].');
  });

  it('does not let one block swallow the next when a description contains ]', () => {
    const result = parseExtractedText(
      'Body.\n\n[Embedded image 1: Shows a[b] mapping.]\n\n[Embedded image 2: Second.]',
    );
    expect(result.images).toHaveLength(2);
    expect(result.images[0].description).toBe('Shows a[b] mapping.');
    expect(result.images[1].description).toBe('Second.');
  });

  it('handles a description that itself mentions the marker syntax', () => {
    // The nested text is a real marker as far as the regex is concerned, so it
    // starts a new block. What matters is that NOTHING IS LOST — both pieces
    // still render, rather than one being silently dropped.
    const result = parseExtractedText(
      'Body.\n\n[Embedded image 1: A slide reading [Embedded image 2: nested].]',
    );
    const combined = result.images.map((i) => i.description).join(' ');
    expect(result.images.length).toBeGreaterThanOrEqual(1);
    expect(combined).toContain('nested');
    expect(result.body).toBe('Body.');
  });

  it('handles an empty description without crashing', () => {
    const result = parseExtractedText('Body.\n\n[Embedded image 1: ]');
    expect(result.images).toEqual([{ index: 1, description: '' }]);
  });

  it('tolerates irregular whitespace in the marker', () => {
    const result = parseExtractedText('Body.\n\n[Embedded image   3 :   Spaced out.]');
    expect(result.images).toEqual([{ index: 3, description: 'Spaced out.' }]);
  });

  it('keeps text that follows the final block', () => {
    const result = parseExtractedText(
      'Body.\n\n[Embedded image 1: An icon.]\n\nTrailing note.',
    );
    // The tail rides along with the last description rather than vanishing —
    // failing open beats losing the user's content.
    expect(result.images[0].description).toContain('An icon.');
    expect(
      result.body + result.images.map((i) => i.description).join(''),
    ).toContain('Trailing note.');
  });

  it('is idempotent across repeated calls (regex lastIndex is reset)', () => {
    const text = 'Body.\n\n[Embedded image 1: One.]\n\n[Embedded image 2: Two.]';
    const first = parseExtractedText(text);
    const second = parseExtractedText(text);
    expect(second).toEqual(first);
    expect(second.images).toHaveLength(2);
  });
});

describe('imageCountMismatch', () => {
  it('is false when every counted image parsed', () => {
    const parsed = parseExtractedText(
      'B.\n\n[Embedded image 1: One.]\n\n[Embedded image 2: Two.]',
    );
    expect(imageCountMismatch(parsed, 2)).toBe(false);
  });

  it('is true when the backend dropped an empty description', () => {
    // Q6: build_embedded_appendix silently skips empty descriptions, so this
    // is ordinary behaviour — the UI says "Showing 1 of 2 images".
    const parsed = parseExtractedText('B.\n\n[Embedded image 1: Only one.]');
    expect(imageCountMismatch(parsed, 2)).toBe(true);
  });

  it('is false when nothing parsed at all (that is the fallback path)', () => {
    const parsed = parseExtractedText('No markers here.');
    expect(imageCountMismatch(parsed, 3)).toBe(false);
  });
});

describe('splitImageText', () => {
  it('pulls out quoted text found in the image', () => {
    const { prose, imageText } = splitImageText(
      'A diagram of three layers. Visible text reads "input → hidden"',
    );
    expect(imageText).toBe('input → hidden');
    expect(prose).toBe('A diagram of three layers.');
  });

  it('returns the description untouched when there is no text line', () => {
    const { prose, imageText } = splitImageText('A photograph of a lake.');
    expect(imageText).toBeNull();
    expect(prose).toBe('A photograph of a lake.');
  });
});

describe('escapeRawHtmlTags', () => {
  it('escapes raw HTML tags in prose while preserving inline code and line count', () => {
    const input = 'Use <div class="container"> and `<span>` in HTML.\nNext line.';
    const output = escapeRawHtmlTags(input);
    expect(output).toBe(
      'Use \\<div class="container"> and `<span>` in HTML.\nNext line.',
    );
    expect(output.split('\n')).toHaveLength(input.split('\n').length);
  });
});

describe('computeInlineImagePlacements', () => {
  it('places diagrams right after their lead-in paragraphs in document order', () => {
    const doc = [
      '## Decorator Design Pattern',
      '',
      "Let's understand this concept with a simple example and a diagram:",
      '',
      '- PlainCoffee is the base class.',
      '',
      '## Structure of the Decorator Pattern',
      '',
      'The Decorator Pattern consists of four key components:',
      '',
      '1. Component',
    ].join('\n');

    const placements = computeInlineImagePlacements(doc, [
      { index: 1, description: 'Coffee class diagram.' },
      { index: 2, description: 'UML structure diagram.' },
    ]);

    expect(placements.get(3)?.[0]?.index).toBe(1);
    expect(placements.get(9)?.[0]?.index).toBe(2);
  });

  it('places images across bulleted slides and outlines without prose paragraphs', () => {
    const slideDoc = [
      '## Slide 1: Course Introduction',
      '- Department of Software Engineering',
      '- Course Instructor',
      '',
      '## Slide 2: Security Overview',
      '- Network security',
      '- Cloud security',
      '',
      '## Slide 3: Statistics and Reports',
      '- IBM Report 2024',
      '- Top 10 Mobile Malware Programs',
    ].join('\n');

    const placements = computeInlineImagePlacements(slideDoc, [
      { index: 1, description: 'Campus photo' },
      { index: 2, description: 'Network diagram' },
      { index: 3, description: 'Malware chart' },
    ]);

    // All 3 images should be placed inline across candidate lines
    const totalPlaced = Array.from(placements.values()).reduce((acc, arr) => acc + arr.length, 0);
    expect(totalPlaced).toBe(3);
  });

  it('distributes 10+ images across a large presentation without dropping them', () => {
    const sections = Array.from({ length: 15 }, (_, i) => [
      '## Topic ' + (i + 1),
      '- Detail point A for section ' + (i + 1),
      '- Detail point B for section ' + (i + 1),
      '',
    ].join('\n')).join('\n');

    const tenImages = Array.from({ length: 10 }, (_, i) => ({
      index: i + 1,
      description: 'Analysis description for diagram ' + (i + 1),
    }));

    const placements = computeInlineImagePlacements(sections, tenImages);
    const totalPlaced = Array.from(placements.values()).reduce((acc, arr) => acc + arr.length, 0);
    expect(totalPlaced).toBe(10);
  });

  it('places page-1 cover image at line 0 and QR image right after its tracked ALL-CAPS heading', () => {
    const bookDoc = [
      '## The Metamorphosis',
      '',
      'FRANZ KAFKA',
      '',
      'This book is part of **Project Aldus**.',
      '',
      '#### READ AND DOWNLOAD FREE BOOKS',
      '',
      'Scan the code or go to infobooks.org',
      '',
      'One morning Gregor Samsa woke from anxious dreams.',
    ].join('\n');

    const placements = computeInlineImagePlacements(
      bookDoc,
      [
        { index: 1, description: 'Green beetle book cover.' },
        { index: 2, description: 'QR code linking to infobooks.' },
      ],
      [
        {
          index: 1,
          name: 'img_1.jpeg',
          page: 1,
          y_ratio: 0,
          before_text: '',
          after_text: 'The Metamorphosis',
          placement: 'before_start',
          page_count: 100,
        },
        {
          index: 2,
          name: 'img_2.png',
          page: 3,
          y_ratio: 0.18,
          before_text: 'READ AND DO WNLOAD FREE BOOKS',
          after_text: 'Scan the code or go to',
          placement: 'after',
          page_count: 100,
        },
      ],
      100,
    );

    expect(placements.get(0)?.map((i) => i.index)).toEqual([1]);
    expect(placements.get(7)?.map((i) => i.index)).toEqual([2]);
  });

  it('falls back cleanly to after_text, proportional page ratio, and ignores inline code backticks', () => {
    const doc = [
      '`const x = 1` is an inline code sentence.',
      '',
      'Middle explanation paragraph here.',
      '',
      'Closing remarks near the end of the file.',
    ].join('\n');

    const placements = computeInlineImagePlacements(
      doc,
      [
        { index: 1, description: 'Top figure.' },
        { index: 2, description: 'Early page chart.' },
      ],
      [
        {
          index: 1,
          page: 1,
          y_ratio: 0.25,
          before_text: 'Missing OCR text',
          after_text: 'const x = 1 is an inline code sentence.',
          placement: 'after',
          page_count: 20,
        },
        {
          index: 2,
          page: 1,
          y_ratio: 0.6,
          before_text: '',
          after_text: '',
          placement: 'after',
          page_count: 20,
        },
      ],
      20,
    );

    expect(placements.get(0)?.map((i) => i.index)).toEqual([1]);
    // Proportional page 1 / 20 lands near the start (line 1), not the middle/end
    expect(placements.get(1)?.map((i) => i.index)).toEqual([2]);
  });
});
