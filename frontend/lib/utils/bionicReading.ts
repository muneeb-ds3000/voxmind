/**
 * Bionic Reading formatter (brief §9.6 / Assistive Reading).
 *
 * Accelerates reading comprehension and assists neurodivergent/ADHD readers
 * by bolding the initial fixation points (40-50%) of words while preserving
 * natural reading flow and punctuation.
 */

export function formatBionicWord(word: string): string {
  if (!word || word.length <= 1) return word;

  // If word is fenced code or HTML tag, preserve untouched
  if (/^(`|<)[^`>]+(`|>)$/.test(word)) return word;

  // Split into leading punctuation, core alphabetic/numeric word, and trailing punctuation
  const match = word.match(/^([^a-zA-Z0-9]*)([a-zA-Z0-9]+)([^a-zA-Z0-9]*)$/);
  if (!match) return word;

  const [, leading, core, trailing] = match;
  if (!core) return word;

  let fixationLen = 1;
  if (core.length <= 3) {
    fixationLen = 1;
  } else if (core.length === 4) {
    fixationLen = 2;
  } else {
    fixationLen = Math.ceil(core.length * 0.45);
  }

  const prefix = core.slice(0, fixationLen);
  const suffix = core.slice(fixationLen);

  return `${leading}**${prefix}**${suffix}${trailing}`;
}

export function applyBionicReading(text: string): string {
  if (!text) return '';

  return text
    .split('\n')
    .map((line) => {
      // Don't modify code fences, markdown tables, or raw links
      if (
        line.startsWith('```') ||
        line.startsWith('|') ||
        line.startsWith('http://') ||
        line.startsWith('https://')
      ) {
        return line;
      }

      // Preserve markdown headers syntax ("## ", "### ")
      const headerMatch = line.match(/^(#{1,6}\s+)(.*)$/);
      if (headerMatch) {
        const words = headerMatch[2].split(/\s+/).map(formatBionicWord);
        return `${headerMatch[1]}${words.join(' ')}`;
      }

      // Preserve list bullets ("- ", "* ", "1. ")
      const listMatch = line.match(/^(\s*(?:[-*+]|\d+\.)\s+)(.*)$/);
      if (listMatch) {
        const words = listMatch[2].split(/\s+/).map(formatBionicWord);
        return `${listMatch[1]}${words.join(' ')}`;
      }

      // Standard prose line
      return line.split(/\s+/).map(formatBionicWord).join(' ');
    })
    .join('\n');
}
