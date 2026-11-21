/**
 * Human-readable formatting for first-run model downloads (size, rate, ETA).
 */

export function formatTransferSize(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) return `${Math.round(safe)} B`;
  const kb = safe / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = safe / (1024 * 1024);
  if (mb < 1024) {
    return mb < 10 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`;
  }
  const gb = safe / (1024 * 1024 * 1024);
  return `${gb.toFixed(2)} GB`;
}

export function formatTransferSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '';
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`;
  const kb = bytesPerSecond / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB/s`;
  const mb = bytesPerSecond / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB/s`;
}

export function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
    return 'Estimating time…';
  }
  const safe = Math.round(seconds);
  if (safe <= 0) return 'Finishing…';
  if (safe < 60) return `~${safe}s left`;
  const totalMinutes = Math.floor(safe / 60);
  const remSeconds = safe % 60;
  if (totalMinutes < 60) {
    return remSeconds > 0 ? `~${totalMinutes}m ${remSeconds}s left` : `~${totalMinutes}m left`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  return remMinutes > 0 ? `~${hours}h ${remMinutes}m left` : `~${hours}h left`;
}

export interface DownloadableArtifactLike {
  name: string;
  label: string;
  kind?: string;
  task?: string;
  downloadable: boolean;
  present: boolean;
  approx_size_mb: number;
  action?: string | null;
}

export interface MissingDownloadSummary<
  T extends DownloadableArtifactLike = DownloadableArtifactLike,
> {
  items: T[];
  totalMb: number;
  hasMissing: boolean;
}

export function getMissingDownloadableSummary<T extends DownloadableArtifactLike>(
  artifacts: readonly T[] | null | undefined,
): MissingDownloadSummary<T> {
  if (!artifacts || artifacts.length === 0) {
    return { items: [], totalMb: 0, hasMissing: false };
  }
  const items = artifacts.filter((a) => a.downloadable && !a.present);
  const totalMb = items.reduce(
    (sum, item) =>
      sum +
      (Number.isFinite(item.approx_size_mb) ? Math.max(0, item.approx_size_mb) : 0),
    0,
  );
  return {
    items,
    totalMb,
    hasMissing: items.length > 0,
  };
}
