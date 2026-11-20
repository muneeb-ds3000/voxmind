export interface VoxMindDesktopBridge {
  isDesktop: boolean;
  apiBaseUrl: string;
  version?: string;
  platform?: string;
  openExternal?: (url: string) => Promise<void> | void;
  openDataFolder?: () => Promise<void> | void;
  openLogsFolder?: () => Promise<void> | void;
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
