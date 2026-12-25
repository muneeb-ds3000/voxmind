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

export interface DesktopDownloadPrefs {
  askDownloadLocation: boolean;
  lastDownloadDir: string | null;
}

export interface CudaDownloadState {
  status: 'idle' | 'downloading' | 'extracting' | 'installed' | 'error' | 'cancelled';
  backend: 'cuda_v12' | 'cuda_v13' | null;
  version: string | null;
  downloadedBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  percent: number;
  etaSeconds: number | null;
  currentFile: string | null;
  error: string | null;
}

export interface OllamaAccelState {
  managed: boolean;
  activeBackend?: 'cuda' | 'vulkan' | 'cpu' | 'external';
  vulkanEnabled: boolean;
  igpuAcceleration: boolean;
  igpuFallbackActive: boolean;
  igpuFallbackReason: string | null;
  cacheRamDisabled: boolean;
  cudaInstalled?: boolean;
  cudaEnabled?: boolean;
  cudaBackend?: 'cuda_v12' | 'cuda_v13' | null;
  cudaVersion?: string | null;
  cudaVersionMatches?: boolean;
  cudaSizeBytes?: number;
  cudaFallbackActive?: boolean;
  cudaFallbackReason?: string | null;
  bundledOllamaVersion?: string | null;
  cudaDownload?: CudaDownloadState;
}

export interface VoxMindWindowControls {
  minimize: () => Promise<void> | void;
  toggleMaximize: () => Promise<boolean> | void;
  close: () => Promise<void> | void;
  isMaximized?: () => Promise<boolean>;
  startDragging?: () => Promise<void> | void;
  onMaximizedChange?: (callback: (maximized: boolean) => void) => () => void;
}

export interface VoxMindDesktopBridge {
  isDesktop: boolean;
  shell?: 'electron' | 'tauri';
  apiBaseUrl: string;
  version?: string;
  platform?: string;
  systemRamGb?: number | null;
  windowControls?: VoxMindWindowControls;
  setTheme?: (theme: string) => Promise<boolean> | void;
  getOllamaAccelState?: () => Promise<OllamaAccelState | null>;
  setIgpuAcceleration?: (enabled: boolean) => Promise<OllamaAccelState | null>;
  setCudaRunnerEnabled?: (enabled: boolean) => Promise<OllamaAccelState | null>;
  downloadCudaRunner?: (
    options?: { backend?: 'cuda_v12' | 'cuda_v13' },
  ) => Promise<{ state: CudaDownloadState; accel: OllamaAccelState } | null>;
  cancelCudaRunnerDownload?: () => Promise<boolean>;
  removeCudaRunner?: () => Promise<OllamaAccelState | null>;
  onCudaRunnerProgress?: (
    callback: (state: CudaDownloadState) => void,
  ) => () => void;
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
  getDownloadPrefs?: () => Promise<DesktopDownloadPrefs>;
  setAskDownloadLocation?: (enabled: boolean) => Promise<DesktopDownloadPrefs>;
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
    ? `${base}/api/files/${fileId}/podcast/audio?mt=${encodeURIComponent(token)}`
    : `${base}/api/files/${fileId}/podcast/audio`;
}
