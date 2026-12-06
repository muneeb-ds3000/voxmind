export type DesktopUpdateStatus =
  | 'idle'
  | 'unsupported'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface DesktopUpdateState {
  status: DesktopUpdateStatus;
  currentVersion: string;
  availableVersion: string | null;
  releaseNotes: string | null;
  releaseDate: string | null;
  percent: number;
  transferredBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  checkedAt: string | null;
  error: string | null;
  supported: boolean;
  autoCheckEnabled?: boolean;
}

export interface VoxMindDesktopUpdater {
  getState: () => Promise<DesktopUpdateState>;
  checkForUpdates: () => Promise<DesktopUpdateState>;
  setAutoCheckEnabled?: (enabled: boolean) => Promise<DesktopUpdateState>;
  downloadUpdate: () => Promise<DesktopUpdateState>;
  installUpdate: () => Promise<boolean>;
  onStatus: (callback: (state: DesktopUpdateState) => void) => () => void;
}

export interface DesktopDownloadEvent {
  filename: string;
  filePath: string;
  totalBytes: number;
  mimeType?: string;
  completedAt: string;
}

export interface DesktopFileActionResult {
  ok: boolean;
  error?: string;
}

export interface OllamaAccelState {
  managed: boolean;
  vulkanEnabled: boolean;
  igpuAcceleration: boolean;
  igpuFallbackActive: boolean;
  igpuFallbackReason: string | null;
  cacheRamDisabled: boolean;
}

export interface VoxMindDesktopBridge {
  isDesktop: boolean;
  apiBaseUrl: string;
  version?: string;
  platform?: string;
  systemRamGb?: number | null;
  setTheme?: (theme: string) => Promise<boolean> | void;
  getOllamaAccelState?: () => Promise<OllamaAccelState | null>;
  setIgpuAcceleration?: (enabled: boolean) => Promise<OllamaAccelState | null>;
  writeClipboard?: (payload: {
    text?: string;
    html?: string;
    rtf?: string;
  }) => Promise<boolean>;
  openExternal?: (url: string) => Promise<void> | void;
  openDataFolder?: () => Promise<void> | void;
  openLogsFolder?: () => Promise<void> | void;
  openFile?: (filePath: string) => Promise<DesktopFileActionResult>;
  showInFolder?: (filePath: string) => Promise<DesktopFileActionResult>;
  onDownloadComplete?: (
    callback: (payload: DesktopDownloadEvent) => void,
  ) => () => void;
  updater?: VoxMindDesktopUpdater;
}

const DEFAULT_API_BASE_URL = 'http://localhost:8000';

/**
 * Resolve the backend API base URL cleanly at runtime.
 *
 * Inside the Electron desktop app, `window.voxmindDesktop.apiBaseUrl` injects the
 * dynamically allocated local backend port so compiled standalone builds never
 * stay pinned to a hardcoded port.
 */
export function resolveApiBaseUrl(
  desktopBridge?: { apiBaseUrl?: string | null } | null,
  envUrl?: string | null,
): string {
  const desktopUrl = desktopBridge?.apiBaseUrl?.trim().replace(/\/+$/, '');
  if (desktopUrl) return desktopUrl;

  const fallbackEnv = envUrl?.trim().replace(/\/+$/, '');
  if (fallbackEnv) return fallbackEnv;

  return DEFAULT_API_BASE_URL;
}

export function getDesktopBridge(): VoxMindDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { voxmindDesktop?: VoxMindDesktopBridge })
    .voxmindDesktop;
}

export function buildPodcastAudioUrl(
  fileId: number,
  token?: string | null,
  baseUrl?: string | null,
): string {
  const desktopBridge = getDesktopBridge();
  const base =
    baseUrl?.trim().replace(/\/+$/, '') ||
    resolveApiBaseUrl(desktopBridge, process.env.NEXT_PUBLIC_API_BASE_URL);
  return token
    ? `${base}/api/files/${fileId}/podcast/audio?token=${encodeURIComponent(token)}`
    : `${base}/api/files/${fileId}/podcast/audio`;
}
