/**
 * Deterministic < 1 ms document archetype classifier for adaptive reading layout.
 *
 * Maps any uploaded document (PDF, DOCX, PPTX, EPUB, MD, TXT) into one of four
 * publication typography profiles without modifying or distorting the author's
 * semantic headings, numbering, or citations:
 *
 * - `study`    : Microsoft / study-guide style (notes, lists, bold concepts, callouts)
 * - `academic` : IEEE / APA research paper style (abstract/references, citations, subsections)
 * - `book`     : Chicago narrative / novel / play style (continuous prose, dialogue, chapters)
 * - `slides`   : Presentation deck style (`.pptx` or `## Slide N` decks)
 */

export type DocumentArchetype = 'study' | 'academic' | 'book' | 'slides';
export type ReadingLayoutPreset = 'auto' | DocumentArchetype;

export interface DocumentArchetypeMeta {
  id: ReadingLayoutPreset;
  label: string;
  shortLabel: string;
  hint: string;
}

export const READING_LAYOUT_PRESETS: readonly DocumentArchetypeMeta[] = [
  {
    id: 'auto',
    label: 'Auto',
    shortLabel: 'Auto',
    hint: 'Matches spacing & hierarchy automatically to study notes, papers, books, or slides.',
  },
  {
    id: 'study',
    label: 'Study & Docs',
    shortLabel: 'Study',
    hint: 'Clear topic separation, nested lists, and highlighted exam/note callouts.',
  },
  {
    id: 'academic',
    label: 'Academic',
    shortLabel: 'Academic',
    hint: 'IEEE / APA-inspired section borders, crisp subsection hierarchy, and table framing.',
  },
  {
    id: 'book',
    label: 'Book & Story',
    shortLabel: 'Book',
    hint: 'Chicago-inspired literary rhythm, chapter breathing room, and scene-break flow.',
  },
  {
    id: 'slides',
    label: 'Slides',
    shortLabel: 'Slides',
    hint: 'Distinct visual dividers and accented headers for each presentation slide.',
  },
] as const;

const SLIDE_HEADING_RE = /^#{1,3}\s+Slide\s+\d+\b/im;
const CHAPTER_HEADING_RE = /^#{1,3}\s+(?:Chapter|Prologue|Epilogue|Part|Act|Scene)\b/im;
const ACADEMIC_SECTION_RE =
  /^#{1,3}\s+(?:\d+(?:\.\d+)?\.?\s+)?(?:Abstract|Introduction|Related\s+Work|Methodology|Methods|Literature\s+Review|Experimental\s+Setup|Results|Discussion|Conclusion|References|Bibliography|Acknowledgments?)\b/im;
const IEEE_CITATION_RE = /\[\d+(?:\s*,\s*\d+)*\]/g;
const APA_CITATION_RE = /\([A-Z][A-Za-z-]+(?:\s+(?:&|and)\s+[A-Z][A-Za-z-]+|\s+et\s+al\.)?,\s*(?:19|20)\d{2}[a-z]?\)/g;
const SUBSECTION_NUM_RE = /^#{2,4}\s+\d+\.\d+(?:\.\d+)?\b/m;
const DIALOGUE_QUOTE_RE = /["“][^"\n”]{6,}["”]/;
const PLAY_SPEAKER_RE = /^[A-Z][A-Z0-9 .'-]{1,20}:\s+\S/;
const LIST_LINE_RE = /^[ \t]*(?:[-*+]|\d+\.)\s+/;

export function detectDocumentArchetype(
  markdown: string,
  fileType?: string | null,
): DocumentArchetype {
  const ft = (fileType ?? '').trim().toUpperCase();
  if (ft === 'PPTX' || ft === 'PPT') {
    return 'slides';
  }
  const text = (markdown || '').trim();
  if (!text) return 'study';

  const lines = text.split('\n');
  let slideHeadings = 0;
  let totalContentLines = 0;
  let listLines = 0;
  let codeFences = 0;
  let tableLines = 0;
  let dialogueLines = 0;
  let playLines = 0;
  let proseLines = 0;
  let proseChars = 0;
  let inFence = false;

  // Sample up to 600 lines for instant <1 ms performance even on 500-page books.
  const limit = Math.min(lines.length, 600);
  for (let i = 0; i < limit; i += 1) {
    const line = lines[i];
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      codeFences += 1;
      continue;
    }
    if (inFence) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed === '---') continue;
    totalContentLines += 1;

    if (SLIDE_HEADING_RE.test(trimmed)) {
      slideHeadings += 1;
    }
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.split('|').length >= 3) {
      tableLines += 1;
      continue;
    }
    if (LIST_LINE_RE.test(line)) {
      listLines += 1;
      continue;
    }
    if (trimmed.startsWith('#')) {
      continue;
    }
    if (PLAY_SPEAKER_RE.test(trimmed)) {
      playLines += 1;
    }
    if (DIALOGUE_QUOTE_RE.test(trimmed)) {
      dialogueLines += 1;
    }
    proseLines += 1;
    proseChars += trimmed.length;
  }

  if (slideHeadings >= 2) {
    return 'slides';
  }

  const sampleText = lines.slice(0, limit).join('\n');
  const ieeeHits = (sampleText.match(IEEE_CITATION_RE) ?? []).length;
  const apaHits = (sampleText.match(APA_CITATION_RE) ?? []).length;
  const hasAcademicSection = ACADEMIC_SECTION_RE.test(sampleText);
  const hasSubsections = SUBSECTION_NUM_RE.test(sampleText);
  const academicScore =
    (hasAcademicSection ? 2 : 0) +
    (ieeeHits >= 3 ? 2 : ieeeHits >= 1 ? 1 : 0) +
    (apaHits >= 2 ? 2 : apaHits >= 1 ? 1 : 0) +
    (hasSubsections ? 1 : 0);

  const listRatio = totalContentLines > 0 ? listLines / totalContentLines : 0;
  const avgProseLen = proseLines > 0 ? proseChars / proseLines : 0;
  const hasChapters = CHAPTER_HEADING_RE.test(sampleText);

  // Literary novel, short story, or play script -> Book & Story (Chicago rhythm)
  if (
    codeFences === 0 &&
    tableLines === 0 &&
    listRatio < 0.12 &&
    academicScore < 3 &&
    (playLines >= 4 ||
      dialogueLines >= 3 ||
      (hasChapters && proseLines >= 4) ||
      (proseLines >= 6 && avgProseLen >= 165))
  ) {
    return 'book';
  }

  if (academicScore >= 3) {
    return 'academic';
  }

  return 'study';
}

export function resolveDocumentArchetype(
  preset: ReadingLayoutPreset | undefined,
  markdown: string,
  fileType?: string | null,
): { archetype: DocumentArchetype; isAuto: boolean } {
  if (preset && preset !== 'auto') {
    return { archetype: preset, isAuto: false };
  }
  return {
    archetype: detectDocumentArchetype(markdown, fileType),
    isAuto: true,
  };
}
