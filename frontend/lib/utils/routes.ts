/**
 * Centralized frontend route helpers for static-export compatibility (A7).
 *
 * Uses static path `/app/files/view?id=<id>` so Next.js `output: 'export'`
 * builds a 100% static bundle requiring zero Node.js runtime server in Electron
 * (and ready for future Tauri v2 `frontendDist`).
 */

export function fileDetailHref(fileId: number | string): string {
  return `/app/files/view?id=${encodeURIComponent(String(fileId))}`;
}

export function isViewingFileDetail(
  pathname: string | null | undefined,
  fileId: number | string,
  search = '',
): boolean {
  const targetId = String(fileId);
  if (pathname === `/app/files/${targetId}`) return true;
  if (pathname === '/app/files/view') {
    try {
      const sp = new URLSearchParams(search);
      return sp.get('id') === targetId;
    } catch {
      return false;
    }
  }
  return false;
}
