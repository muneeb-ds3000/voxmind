import { describe, expect, it } from 'vitest';
import {
  detectDocumentArchetype,
  resolveDocumentArchetype,
} from './documentArchetype';

describe('documentArchetype', () => {
  it('detects slide decks from PPTX file type or Slide headings', () => {
    expect(detectDocumentArchetype('# Overview\n- Bullet one', 'PPTX')).toBe('slides');
    expect(
      detectDocumentArchetype('## Slide 1\nIntro\n\n## Slide 2\nDetails', 'PDF'),
    ).toBe('slides');
  });

  it('detects literary novels and plays as book archetype', () => {
    const novel = [
      '# The Metamorphosis',
      '',
      '## Chapter I',
      '',
      'One morning, when Gregor Samsa woke from troubled dreams, he found himself transformed in his bed into a horrible vermin.',
      '',
      '"Gregor!" cried his mother from behind the door. "It is already quarter to seven!"',
      '',
      '"Yes, Mother, I am getting up right now," replied Gregor softly.',
      '',
      '"Did you hear how strangely he spoke?" whispered his sister in the hallway.',
    ].join('\n');
    expect(detectDocumentArchetype(novel, 'PDF')).toBe('book');
  });

  it('detects academic papers with abstract, subsections, and IEEE/APA citations', () => {
    const paper = [
      '# Scalable Local Speech Synthesis',
      '',
      '## Abstract',
      '',
      'We evaluate quantized ONNX neural voices across consumer CPUs [1], [2], [3].',
      '',
      '## 1.1 Methodology',
      '',
      'Following prior benchmarks (Smith et al., 2024) and (Doe, 2023), we measure RTF.',
      '',
      '## References',
      '',
      '[1] Example citation.',
    ].join('\n');
    expect(detectDocumentArchetype(paper, 'PDF')).toBe('academic');
  });

  it('defaults structured study notes and docs to study and honors explicit preset override', () => {
    const notes = [
      '# Chapter 17 – Software Testing Strategies',
      '',
      '## 1. Strategic Approach',
      '',
      '1. **Technical reviews before testing**',
      '    - Many errors are removed early',
      '2. **Testing starts small**',
      '    - Begin with individual components',
    ].join('\n');
    expect(detectDocumentArchetype(notes, 'DOCX')).toBe('study');
    expect(resolveDocumentArchetype('auto', notes, 'DOCX')).toEqual({
      archetype: 'study',
      isAuto: true,
    });
    expect(resolveDocumentArchetype('book', notes, 'DOCX')).toEqual({
      archetype: 'book',
      isAuto: false,
    });
  });
});
