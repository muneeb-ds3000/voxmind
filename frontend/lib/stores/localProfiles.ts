'use client';

/**
 * Non-sensitive local desktop profile history stored in localStorage.
 * Allows instant one-click profile selection on the desktop sign-in screen
 * while preserving full JWT verification on the FastAPI backend.
 */

export interface LocalProfile {
  id: number;
  name: string;
  email: string;
  lastUsedAt: string;
}

const PROFILES_KEY = 'voxmind.desktop.profiles.v1';
const MAX_PROFILES = 8;

export function getLocalProfiles(): LocalProfile[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PROFILES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is LocalProfile =>
          Boolean(item) &&
          typeof item.id === 'number' &&
          typeof item.name === 'string' &&
          typeof item.email === 'string' &&
          typeof item.lastUsedAt === 'string',
      )
      .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
  } catch {
    return [];
  }
}

export function saveLocalProfile(user: {
  id: number;
  name: string;
  email: string;
}): void {
  if (typeof window === 'undefined') return;
  const emailNorm = user.email.trim().toLowerCase();
  if (!emailNorm) return;

  const existing = getLocalProfiles().filter(
    (p) => p.email.trim().toLowerCase() !== emailNorm,
  );
  const next: LocalProfile[] = [
    {
      id: user.id,
      name: user.name.trim() || emailNorm,
      email: user.email.trim(),
      lastUsedAt: new Date().toISOString(),
    },
    ...existing,
  ].slice(0, MAX_PROFILES);

  try {
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify(next));
  } catch {
    /* ignore quota errors */
  }
}

export function removeLocalProfile(email: string): void {
  if (typeof window === 'undefined') return;
  const emailNorm = email.trim().toLowerCase();
  const next = getLocalProfiles().filter(
    (p) => p.email.trim().toLowerCase() !== emailNorm,
  );
  try {
    window.localStorage.setItem(PROFILES_KEY, JSON.stringify(next));
  } catch {
    /* ignore quota errors */
  }
}
