'use strict';

const fs = require('node:fs');
const path = require('node:path');

const THEME_PALETTES = {
  paper: {
    bg: '#FFFDF7',
    card: '#FFFDF7',
    border: '#E7E0D4',
    ink: '#2A2A32',
    muted: '#7A7A85',
    track: '#EFEAE0',
    isDark: false,
  },
  sepia: {
    bg: '#F4ECD8',
    card: '#FAF4E6',
    border: '#D8CBB2',
    ink: '#2C241B',
    muted: '#6C5F51',
    track: '#EAE0CA',
    isDark: false,
  },
  sage: {
    bg: '#EEF3EE',
    card: '#F8FBF8',
    border: '#C9D8CC',
    ink: '#1E2D24',
    muted: '#556B5E',
    track: '#E3ECE4',
    isDark: false,
  },
  dark: {
    bg: '#0F141B',
    card: '#1C2430',
    border: '#2C3748',
    ink: '#E8EDF4',
    muted: '#98A5B8',
    track: '#171E28',
    isDark: true,
  },
  midnight: {
    bg: '#07090D',
    card: '#10141C',
    border: '#1F2735',
    ink: '#EDF2F8',
    muted: '#8D9BB0',
    track: '#0C1017',
    isDark: true,
  },
  nord: {
    bg: '#1E2430',
    card: '#283040',
    border: '#3B465C',
    ink: '#E5ECF5',
    muted: '#99A8C2',
    track: '#232A38',
    isDark: true,
  },
};

const DESKTOP_TITLEBAR_HEIGHT = 32;

const VALID_THEMES = new Set([...Object.keys(THEME_PALETTES), 'system']);

function normalizeThemeId(theme) {
  const key = typeof theme === 'string' ? theme.trim().toLowerCase() : '';
  return VALID_THEMES.has(key) ? key : 'paper';
}

function resolveNativeThemeSource(theme) {
  const normalized = normalizeThemeId(theme);
  if (normalized === 'system') return 'system';
  return THEME_PALETTES[normalized].isDark ? 'dark' : 'light';
}

function resolveThemeSplashPalette(theme, systemDark = false) {
  const normalized = normalizeThemeId(theme);
  const effective = normalized === 'system' ? (systemDark ? 'dark' : 'paper') : normalized;
  return {
    theme: effective,
    ...THEME_PALETTES[effective],
  };
}

function resolveTitleBarOverlay(theme, systemDark = false) {
  const palette = resolveThemeSplashPalette(theme, systemDark);
  return {
    color: palette.bg,
    symbolColor: palette.ink,
    height: DESKTOP_TITLEBAR_HEIGHT,
  };
}

function readDesktopPrefs(prefsPath) {
  if (!prefsPath) return {};
  try {
    if (!fs.existsSync(prefsPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function updateDesktopPrefs(prefsPath, patch) {
  if (!prefsPath) return {};
  const tmpPath = `${prefsPath}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
    const existing = readDesktopPrefs(prefsPath);
    const merged = { ...existing, ...(patch && typeof patch === 'object' ? patch : {}) };
    fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2), 'utf8');
    fs.renameSync(tmpPath, prefsPath);
    return merged;
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    return {};
  }
}

function sanitizeWindowBounds(raw, displays = []) {
  if (!raw || typeof raw !== 'object') return null;

  const width = Number(raw.width);
  const height = Number(raw.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;

  const clampedWidth = Math.max(960, Math.round(width));
  const clampedHeight = Math.max(620, Math.round(height));
  const isMaximized = raw.isMaximized === undefined ? true : Boolean(raw.isMaximized);

  const hasPos = Number.isFinite(raw.x) && Number.isFinite(raw.y);
  let x = hasPos ? Math.round(Number(raw.x)) : undefined;
  let y = hasPos ? Math.round(Number(raw.y)) : undefined;

  if (hasPos && Array.isArray(displays) && displays.length > 0) {
    const visible = displays.some((disp) => {
      const area = disp?.workArea || disp?.bounds || disp;
      if (!area) return false;
      const ax = Number(area.x ?? 0);
      const ay = Number(area.y ?? 0);
      const aw = Number(area.width ?? 0);
      const ah = Number(area.height ?? 0);
      const overlapX = Math.min(x + clampedWidth, ax + aw) - Math.max(x, ax);
      const overlapY = Math.min(y + clampedHeight, ay + ah) - Math.max(y, ay);
      return overlapX >= 120 && overlapY >= 80;
    });
    if (!visible) {
      x = undefined;
      y = undefined;
    }
  }

  return {
    width: clampedWidth,
    height: clampedHeight,
    ...(x !== undefined && y !== undefined ? { x, y } : {}),
    isMaximized,
  };
}

module.exports = {
  DESKTOP_TITLEBAR_HEIGHT,
  THEME_PALETTES,
  normalizeThemeId,
  resolveNativeThemeSource,
  resolveThemeSplashPalette,
  resolveTitleBarOverlay,
  readDesktopPrefs,
  updateDesktopPrefs,
  sanitizeWindowBounds,
};
