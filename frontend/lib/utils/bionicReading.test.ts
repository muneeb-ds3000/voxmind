import { describe, expect, it } from 'vitest';
import { applyBionicReading, formatBionicWord } from './bionicReading';

describe('bionicReading', () => {
  it('bolds initial fixation characters of single words', () => {
    expect(formatBionicWord('the')).toBe('**t**he');
    expect(formatBionicWord('book')).toBe('**bo**ok');
    expect(formatBionicWord('reading')).toBe('**read**ing');
  });

  it('preserves leading and trailing punctuation', () => {
    expect(formatBionicWord('"algorithm",')).toBe('"**algor**ithm",');
    expect(formatBionicWord('(fast)')).toBe('(**fa**st)');
  });

  it('transforms multi-line markdown while keeping structure', () => {
    const input = '## Hello World\n- Simple bullet point\nNormal paragraph text.';
    const output = applyBionicReading(input);
    expect(output).toContain('## **Hel**lo **Wor**ld');
    expect(output).toContain('- **Sim**ple **bul**let **poi**nt');
    expect(output).toContain('**Nor**mal **parag**raph **te**xt.');
  });
});
