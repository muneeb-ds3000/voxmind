/**
 * Typefaces (brief §2.3, §13.2 Fix 1).
 *
 * `next/font/google` downloads these at BUILD time and serves them from the
 * app's own origin. That matters more here than it usually would: a runtime
 * request to fonts.googleapis.com would be a network call on every page load,
 * visibly contradicting the local-first thesis — and on a genuinely offline
 * machine the UI would fall back to system fonts and look broken.
 *
 * The general rule this is one instance of: no runtime CDN for anything.
 * Fonts, icons, scripts, stylesheets — everything ships in the bundle.
 */
import { Bricolage_Grotesque, Plus_Jakarta_Sans } from 'next/font/google';

/** Display — headings, the wordmark, primary CTA labels, stat numerals. */
export const display = Bricolage_Grotesque({
  subsets: ['latin'],
  weight: ['500', '700', '800'],
  variable: '--font-bricolage',
  display: 'swap',
});

/** Body — all copy, UI labels, form fields, and the long-form reading column. */
export const body = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-jakarta',
  display: 'swap',
});
