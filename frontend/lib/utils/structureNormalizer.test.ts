import { describe, expect, it } from 'vitest';

import { normalizeExtractedStructure } from './structureNormalizer';

describe('normalizeExtractedStructure', () => {
  it('strips decorative emojis, promotes bold title, nests subsections, and preserves math/currency', () => {
    const raw = [
      '**Chapter 17 – Software Testing Strategies (Simplified Notes)**',
      '',
      '## 1. Software Testing – Meaning and Purpose',
      '',
      '👉 **Important exam line:** α ≤ 0.05 and budget = $250 ± 10%.',
      '',
      '## 4. Verification and Validation',
      '',
      '## Verification',
      '',
      '• Ensures software is built **correctly**',
      '📌 **Exam phrase:** *"Are we building the product right?"*',
      '',
      '## Validation',
      '',
      '- Checks against user needs',
    ].join('\n');

    const out = normalizeExtractedStructure(raw);
    expect(out.startsWith('# Chapter 17 – Software Testing Strategies (Simplified Notes)')).toBe(true);
    expect(out).not.toContain('👉');
    expect(out).not.toContain('📌');
    expect(out).toContain('α ≤ 0.05');
    expect(out).toContain('$250 ± 10%');
    expect(out).toContain('### Verification');
    expect(out).toContain('### Validation');
    expect(out).toContain('- Ensures software is built **correctly**');
    expect(out).toContain('> **Important exam line:** α ≤ 0.05');
    expect(out).toContain('> **Exam phrase:** *"Are we building the product right?"*');
  });

  it('preserves 4-space nested list indentation and deduplicates horizontal dividers', () => {
    const raw = [
      '## 3. Strategic Approach',
      '',
      '1. **Technical reviews before testing**',
      '    - Many errors are removed early',
      '2. **Testing starts small**',
      '  - Legacy 2-space nested bullet upgraded cleanly',
      '',
      '---',
      '',
      '---',
      '',
      '## 4. Verification',
    ].join('\n');

    const out = normalizeExtractedStructure(raw);
    expect(out).toContain('1. **Technical reviews before testing**\n    - Many errors are removed early');
    expect(out).toContain('2. **Testing starts small**\n    - Legacy 2-space nested bullet upgraded cleanly');
    expect(out.split('\n---\n')).toHaveLength(2);
  });

  it('splits smashed inline PowerPoint numbered lists, merges bold runs, and annotates visual slides', () => {
    const raw = [
      '## Classroom Etiquettes',
      '',
      '- Come during **counselling** **hours**.',
      '',
      '## Slide 8',
      '',
      '## Slide 9',
      '',
      '## Breaches',
      '',
      '- Top 10 Attacks of 20241. Change Healthcare2. Snowflake3. UK MoD',
    ].join('\n');

    const out = normalizeExtractedStructure(raw);
    expect(out).toContain('**counselling hours**');
    expect(out).toContain('1. Change Healthcare');
    expect(out).toContain('2. Snowflake');
    expect(out).toContain('3. UK MoD');
    expect(out).toContain('Visual slide');
  });

  it('repairs broken numbered continuations while preserving fenced code blocks', () => {
    const raw = [
      '1. **Coffee Shop:** Add-ons like milk,',
      '',
      'sugar or whipped cream.',
      '2. **Java I/O:** Adds behavior dynamically. 3.',
      '',
      '```ts',
      '// 👉 untouched inside code fence',
      'const n = 1;',
      '```',
    ].join('\n');

    const out = normalizeExtractedStructure(raw);
    expect(out).toContain('1. **Coffee Shop:** Add-ons like milk, sugar or whipped cream.');
    expect(out).toContain('2. **Java I/O:** Adds behavior dynamically.');
    expect(out).not.toContain('dynamically. 3.');
    expect(out).toContain('// 👉 untouched inside code fence');
  });
});
