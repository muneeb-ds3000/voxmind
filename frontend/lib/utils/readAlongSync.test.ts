import { describe, expect, it } from 'vitest';

import {
  alignSentencesWithTimings,
  buildSpokenSentenceIndex,
  expandMultiSentenceTimings,
} from './readAlongSync';

describe('readAlongSync', () => {
  it('attaches indented list continuation lines to the same list item', () => {
    const md = [
      '### Real-World Examples',
      '',
      '1. **Coffee Shop Application:** Customers can customize their coffee with add-ons like milk,',
      '   sugar or whipped cream. Each add-on is dynamically applied.',
      '2. **Video Streaming:** Subtitles can be toggled.',
    ].join('\n');

    const sentences = buildSpokenSentenceIndex(md, new Set(), 30);
    expect(sentences[0]?.type).toBe('heading');
    expect(sentences[1]?.type).toBe('list_item');
    expect(sentences[1]?.startLine).toBe(3);
    expect(sentences[1]?.endLine).toBe(4);
    expect(sentences[1]?.text).toContain('milk, sugar or whipped cream.');
    expect(sentences[2]?.startLine).toBe(3);
    expect(sentences[2]?.endLine).toBe(4);
    expect(sentences[3]?.type).toBe('list_item');
    expect(sentences[3]?.startLine).toBe(5);
  });

  it('reserves trailing weight for unmuted embedded image descriptions', () => {
    const body = 'Decorator pattern adds behavior.\n\nIt wraps components cleanly.';
    const images = [
      {
        index: 1,
        description:
          'A long diagram description explaining Coffee, MilkDecorator, and SugarDecorator relationships in detail.',
      },
    ];

    const withoutImages = buildSpokenSentenceIndex(body, new Set(), 100);
    const withImages = buildSpokenSentenceIndex(body, new Set(), 100, images);

    const lastNoImg = withoutImages[withoutImages.length - 1]!;
    const lastWithImg = withImages[withImages.length - 1]!;
    expect(lastNoImg.endTime).toBeCloseTo(100, 1);
    expect(lastWithImg.endTime).toBeLessThan(55);
  });

  it('expands multi-sentence Kokoro timing spans so every sentence aligns accurately', () => {
    const md = [
      '## Decorator Design Pattern',
      '',
      'The pattern adds features without altering classes. Imagine a pizza with extra toppings. Key features make it reusable.',
    ].join('\n');

    const base = buildSpokenSentenceIndex(md, new Set(), 30);
    const aligned = alignSentencesWithTimings(base, [
      {
        text: 'Decorator Design Pattern. The pattern adds features without altering classes. Imagine a pizza with extra toppings. Key features make it reusable.',
        start: 0,
        end: 20,
      },
    ]);

    const expanded = expandMultiSentenceTimings([
      {
        text: 'Decorator Design Pattern. First sentence. Second sentence.',
        start: 0,
        end: 15,
      },
    ]);
    expect(expanded).toHaveLength(3);

    expect(aligned).toHaveLength(4);
    expect(aligned[0]!.startTime).toBeCloseTo(0, 2);
    expect(aligned[1]!.startTime).toBeCloseTo(aligned[0]!.endTime, 2);
    expect(aligned[2]!.startTime).toBeCloseTo(aligned[1]!.endTime, 2);
    expect(aligned[3]!.endTime).toBeCloseTo(20, 2);
  });
});
