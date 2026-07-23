/**
 * Display formatting. Every function here answers "what does the user read?",
 * never "what did the API send?".
 */

import type { FileType, ProcessingStatus } from '@/types/api';

/** Bytes as the size a person would say out loud. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.round(bytes / 1024)} KB`;
  if (mb < 10) return `${mb.toFixed(1)} MB`;
  return `${Math.round(mb)} MB`;
}

/** Seconds as m:ss — for durations and countdowns alike. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

/**
 * Relative time, in the interface's voice.
 *
 * Falls back to an absolute date past a week: "37 days ago" is arithmetic the
 * reader has to undo, while a date is just the answer.
 */
export function formatRelative(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const seconds = Math.round((Date.now() - then) / 1000);

  if (seconds < 60) return 'just now';
  if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60);
    return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  }
  if (seconds < 86_400) {
    const hours = Math.floor(seconds / 3600);
    return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  }
  if (seconds < 604_800) {
    const days = Math.floor(seconds / 86_400);
    return days === 1 ? 'yesterday' : `${days} days ago`;
  }
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** Day bucket for the grouped history list. */
export function dayGroupLabel(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const startOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

  const diffDays = Math.round((startOfDay(today) - startOfDay(date)) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return date.toLocaleDateString(undefined, { weekday: 'long' });
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/**
 * Page count for the file header. Returns null for pageless formats so callers
 * omit the segment — a DOCX does not have "0 pages", it has no page model.
 */
export function formatPageCount(pageCount: number | null): string | null {
  if (pageCount === null || pageCount <= 0) return null;
  return `${pageCount} page${pageCount === 1 ? '' : 's'}`;
}

export function formatImageCount(count: number): string | null {
  if (count <= 0) return null;
  return `${count} image${count === 1 ? '' : 's'}`;
}

/** Status as a short human label — never the raw enum. */
export const STATUS_LABEL: Record<ProcessingStatus, string> = {
  UPLOADED: 'Getting started',
  EXTRACTING: 'Reading',
  EXTRACTED: 'Ready',
  PENDING_OCR: 'Needs reading',
  SUMMARIZING: 'Thinking',
  GENERATING_AUDIO: 'Making audio',
  COMPLETED: 'Done',
  FAILED: 'Failed',
};

/** The file-type chip. Uppercase already reads as a format badge. */
export function formatFileType(fileType: FileType): string {
  return fileType === 'MARKDOWN' ? 'MD' : fileType;
}

/** Mask an address for the OTP screen: `s•••@example.com`. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain || local.length === 0) return email;
  return `${local[0]}•••@${domain}`;
}
