'use client';

/**
 * Status chip — the one place a ProcessingStatus becomes something a person
 * can read. Never render the raw enum anywhere.
 */

import { Chip, type Tone } from '@/components/ui/Card';
import { STATUS_LABEL } from '@/lib/utils/format';
import type { ProcessingStatus } from '@/types/api';

/** Semantic assignment is fixed (§2.1): sunny = working, mint = done, coral = broke. */
const STATUS_TONE: Record<ProcessingStatus, Tone> = {
  UPLOADED: 'amber',
  EXTRACTING: 'amber',
  EXTRACTED: 'mint',
  PENDING_OCR: 'blue',
  SUMMARIZING: 'amber',
  GENERATING_AUDIO: 'amber',
  COMPLETED: 'mint',
  FAILED: 'coral',
};

export function StatusChip({ status }: { status: ProcessingStatus }) {
  return <Chip tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Chip>;
}
