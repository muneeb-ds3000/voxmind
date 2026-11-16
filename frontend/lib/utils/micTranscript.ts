/** Append a newly transcribed microphone utterance onto existing chat input. */
export function appendDictatedTranscript(current: string, transcript: string): string {
  const clean = transcript.trim();
  if (!clean) return current;
  const trimmedCurrent = current.trim();
  return trimmedCurrent ? `${trimmedCurrent} ${clean}` : clean;
}

/**
 * Remove only the previously inserted microphone transcript when the user taps
 * the microphone again to re-dictate, leaving any manually typed prefix intact.
 */
export function stripLastDictatedTranscript(
  current: string,
  lastDictated: string | null,
): string {
  const target = lastDictated?.trim();
  if (!target) return current;

  const idx = current.lastIndexOf(target);
  if (idx === -1) return current;

  const before = current.slice(0, idx).replace(/\s+$/, '');
  const after = current.slice(idx + target.length).replace(/^\s+/, '');
  if (before && after) return `${before} ${after}`;
  return before || after;
}
