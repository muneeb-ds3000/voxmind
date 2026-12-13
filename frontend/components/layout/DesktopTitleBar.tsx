'use client';

import { useEffect, useSyncExternalStore } from 'react';

import { LogoMark } from '@/components/layout/Logo';

const subscribeNoop = () => () => {};

function getIsWindowsDesktop(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = (
    window as Window & {
      voxmindDesktop?: { isDesktop?: boolean; platform?: string };
    }
  ).voxmindDesktop;
  return Boolean(bridge?.isDesktop && bridge?.platform === 'win32');
}

function getServerSnapshot(): boolean {
  return false;
}

/**
 * Custom theme-matched desktop window titlebar for Electron on Windows.
 *
 * Pairs with Electron `titleBarStyle: 'hidden'` + `titleBarOverlay` (height 32px)
 * so the top bar seamlessly adopts Paper, Sepia, Sage, Dark, Midnight OLED, and
 * Nord surfaces while keeping native Windows minimize/maximize/close controls
 * and Windows 11 Snap Layouts on the right.
 */
export function DesktopTitleBar() {
  const showDesktopBar = useSyncExternalStore(
    subscribeNoop,
    getIsWindowsDesktop,
    getServerSnapshot,
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (showDesktopBar) {
      document.documentElement.dataset.desktopTitlebar = '1';
    } else {
      delete document.documentElement.dataset.desktopTitlebar;
    }
  }, [showDesktopBar]);

  if (!showDesktopBar) return null;

  return (
    <div
      data-testid="desktop-titlebar"
      className="desktop-drag-region fixed inset-x-0 top-0 z-[110] flex h-8 select-none items-center gap-2 border-b border-line/80 bg-paper px-3 pr-[144px] text-ink transition-colors"
    >
      <LogoMark bars="compact" className="h-3.5 w-auto shrink-0" />
      <span className="truncate text-[11.5px] font-medium tracking-tight text-muted">
        VoxMind — your reading buddy
      </span>
    </div>
  );
}
