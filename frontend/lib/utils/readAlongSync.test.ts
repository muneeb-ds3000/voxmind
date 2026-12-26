import { describe, expect, it } from 'vitest';

import {
  alignSentencesWithTimings,
  buildSpokenSentenceIndex,
  computeKaraokeWordIndex,
  expandMultiSentenceTimings,
  findActiveSpokenSentence,
  findActiveTimingSpan,
  splitIntoSentences,
  splitSentenceChunksLossless,
  type SpokenSentence,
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

  it('computes active karaoke word index proportionally and clamps bounds', () => {
    const sentence = 'One two three four';
    expect(computeKaraokeWordIndex(sentence, 10, 10, 14)).toBe(0);
    expect(computeKaraokeWordIndex(sentence, 11.2, 10, 14)).toBe(1);
    expect(computeKaraokeWordIndex(sentence, 12.6, 10, 14)).toBe(2);
    expect(computeKaraokeWordIndex(sentence, 15, 10, 14)).toBe(3);
    expect(computeKaraokeWordIndex('', 1, 0, 2)).toBe(-1);
  });

  it('finds the active expanded timing span for AudioDock playback ticker', () => {
    const spans = [
      { text: 'First sentence. Second longer sentence follows here.', start: 0, end: 10 },
      { text: 'Third sentence.', start: 10, end: 15 },
    ];
    expect(findActiveTimingSpan(spans, 0.5)?.text).toBe('First sentence.');
    expect(findActiveTimingSpan(spans, 7)?.text).toBe(
      'Second longer sentence follows here.',
    );
    expect(findActiveTimingSpan(spans, 12.2)?.text).toBe('Third sentence.');
    expect(findActiveTimingSpan(spans, 20)?.text).toBe('Third sentence.');
    expect(findActiveTimingSpan([], 1)).toBeNull();
  });

  it('losslessly splits curly-quoted dialogue sentences without dropping a single character', () => {
    const kafkaPassage =
      '“Gregor”, somebody called—it was his mother—“it’s quarter to seven. ' +
      'Didn’t you want to go somewhere?” That gentle voice! ' +
      'He contented himself with saying: “Yes, mother, yes, thank you, I’m getting up now.” ' +
      'At the side door his sister came plaintively: “Gregor? Aren’t you well? Do you need anything?”';

    const chunks = splitSentenceChunksLossless(kafkaPassage);
    expect(chunks.map((c) => c.sentence + c.space).join('')).toBe(kafkaPassage);

    const sents = splitIntoSentences(kafkaPassage);
    expect(sents).toContain('Didn’t you want to go somewhere?”');
    expect(sents).toContain('That gentle voice!');
    expect(sents).toContain(
      'He contented himself with saying: “Yes, mother, yes, thank you, I’m getting up now.”',
    );
    expect(sents).toContain('Do you need anything?”');
  });

  it('holds the previous sentence during inter-sentence/paragraph silence pauses without snapping to line 1', () => {
    const sentences: SpokenSentence[] = [
      {
        id: 'h0',
        type: 'heading',
        startLine: 1,
        endLine: 1,
        text: 'Chapter 1.',
        cleanText: 'chapter 1.',
        weight: 10,
        startTime: 0.3,
        endTime: 1.2,
      },
      {
        id: 's1',
        type: 'sentence',
        startLine: 3,
        endLine: 3,
        text: 'First sentence.',
        cleanText: 'first sentence.',
        weight: 15,
        startTime: 2.25,
        endTime: 4.5,
      },
      {
        id: 'muted-or-skipped',
        type: 'heading',
        startLine: 4,
        endLine: 4,
        text: 'Skipped label',
        cleanText: 'skipped label',
        weight: 0,
        startTime: 0,
        endTime: 0,
      },
      {
        id: 's2',
        type: 'sentence',
        startLine: 6,
        endLine: 6,
        text: 'Second sentence.',
        cleanText: 'second sentence.',
        weight: 16,
        startTime: 5.12,
        endTime: 7.4,
      },
    ];

    // Before first heading's pause_before_ms -> stays on first timed sentence
    expect(findActiveSpokenSentence(sentences, 0.1)?.id).toBe('h0');
    // Inside 1.05s chapter pause gap (1.2 -> 2.25) -> stays on Chapter 1
    expect(findActiveSpokenSentence(sentences, 1.7)?.id).toBe('h0');
    // Inside 620ms paragraph pause gap (4.5 -> 5.12) -> holds s1, NEVER snaps to h0 or 0..0 skipped entry!
    expect(findActiveSpokenSentence(sentences, 4.85)?.id).toBe('s1');
    // Once s2 starts -> advances to s2
    expect(findActiveSpokenSentence(sentences, 5.2)?.id).toBe('s2');
    // Trailing silence after end -> holds last timed sentence
    expect(findActiveSpokenSentence(sentences, 7.55)?.id).toBe('s2');
  });

  it('guards abbreviations (Mrs., Mr., Dr., e.g.) and splits long compound semicolon clauses cleanly', () => {
    const passage =
      'That’s all been sorted out.” Mrs. Samsa and Grete bent down over their letters as if intent ' +
      'on continuing with what they were writing; Mr. Samsa saw that the cleaner wanted to start ' +
      'describing everything in detail but, with outstretched hand, he made it quite clear that she was not to. ' +
      'See Fig. 3 (e.g. latency vs. RAM) for Dr. J. K. Smith’s notes.';

    const chunks = splitSentenceChunksLossless(passage);
    expect(chunks.map((c) => c.sentence + c.space).join('')).toBe(passage);

    const sents = splitIntoSentences(passage);
    expect(sents).toEqual([
      'That’s all been sorted out.”',
      'Mrs. Samsa and Grete bent down over their letters as if intent on continuing with what they were writing;',
      'Mr. Samsa saw that the cleaner wanted to start describing everything in detail but, with outstretched hand, he made it quite clear that she was not to.',
      'See Fig. 3 (e.g. latency vs. RAM) for Dr. J. K. Smith’s notes.',
    ]);

    // Short inline semicolon lists remain intact as one sentence
    const shortList = 'We packed apples; oranges; and pears.';
    expect(splitIntoSentences(shortList)).toEqual([shortList]);
  });
});
