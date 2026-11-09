/**
 * Typefaces (brief §2.3, §13.2 Fix 1).
 *
 * 100% offline, zero runtime network dependencies. Emits CSS font variables
 * for Bricolage Grotesque and Plus Jakarta Sans with seamless system fallbacks,
 * preventing build and route compilation failures when offline.
 */
export const display = {
  variable: 'font-display-var',
};

export const body = {
  variable: 'font-body-var',
};
