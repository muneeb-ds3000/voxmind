import { describe, expect, it } from 'vitest';

import {
  appendDictatedTranscript,
  stripLastDictatedTranscript,
} from './micTranscript';

describe('micTranscript', () => {
  it('places transcript into an empty input and removes it on next mic click', () => {
    const first = appendDictatedTranscript('', 'What is Decorator pattern?');
    expect(first).toBe('What is Decorator pattern?');

    const cleared = stripLastDictatedTranscript(first, 'What is Decorator pattern?');
    expect(cleared).toBe('');
  });

  it('removes only the previously dictated segment while preserving manually typed text', () => {
    const withPrefix = appendDictatedTranscript('Quick question:', 'How does MilkDecorator work?');
    expect(withPrefix).toBe('Quick question: How does MilkDecorator work?');

    const stripped = stripLastDictatedTranscript(withPrefix, 'How does MilkDecorator work?');
    expect(stripped).toBe('Quick question:');

    const replaced = appendDictatedTranscript(stripped, 'Explain SugarDecorator.');
    expect(replaced).toBe('Quick question: Explain SugarDecorator.');
  });

  it('leaves manually typed text untouched when nothing prior was dictated', () => {
    expect(stripLastDictatedTranscript('Manual query text', null)).toBe('Manual query text');
    expect(stripLastDictatedTranscript('User rewrote everything', 'Old speech')).toBe(
      'User rewrote everything',
    );
  });
});
