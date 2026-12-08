/**
 * Pure formatting helpers for live pipeline elapsed timers and completion badges.
 */

export function formatElapsed(seconds?: number): string {
  if (!seconds || seconds <= 0) return 'Active';
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function formatRemainingEta(seconds?: number | null): string | null {
  if (seconds === undefined || seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const total = Math.max(1, Math.round(seconds));
  if (total < 5) return '~<5s left';
  if (total < 60) return `~${total}s left`;
  if (total < 3600) {
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return secs >= 10 ? `~${mins}m ${secs}s left` : `~${mins}m left`;
  }
  const hrs = Math.floor(total / 3600);
  const mins = Math.round((total % 3600) / 60);
  return mins > 0 ? `~${hrs}h ${mins}m left` : `~${hrs}h left`;
}

export function formatDuration(seconds?: number): string {
  if (seconds === undefined || seconds === null || seconds < 0) return '0s';
  if (seconds < 1) return '<1s';
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

export function getCompletionLabel(
  stage?: string | null,
  elapsedSeconds?: number,
): string {
  const duration = formatDuration(elapsedSeconds);
  if (!stage) return `Done in ${duration}`;

  const s = stage.toLowerCase();
  if (s.includes('audio') || s.includes('tts') || s.includes('speech')) {
    return `Audio generated in ${duration}`;
  }
  if (s.includes('refin')) {
    if (s.includes('explain') || s.includes('explan')) {
      return `Explanation refined in ${duration}`;
    }
    if (s.includes('summar')) return `Summary refined in ${duration}`;
    return `Refined in ${duration}`;
  }
  if (s.includes('summar') || s.includes('combin')) {
    return `Summary generated in ${duration}`;
  }
  if (s.includes('explain') || s.includes('explan')) {
    return `Explanation generated in ${duration}`;
  }
  if (s.includes('extract') || s.includes('read document') || s.includes('reading')) {
    return `Text extracted in ${duration}`;
  }
  if (s.includes('ocr') || s.includes('pages')) {
    return `OCR completed in ${duration}`;
  }
  if (s.includes('image') || s.includes('visual') || s.includes('describ')) {
    return `Visuals analyzed in ${duration}`;
  }
  return `${stage} in ${duration}`;
}
