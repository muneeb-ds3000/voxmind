'use client';

import { Copy, Minus, Square, X } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { LogoMark } from '@/components/layout/Logo';
import type { VoxMindDesktopBridge } from '@/lib/utils/apiBaseUrl';

const subscribeNoop = () => () => {};

function getDesktopBridge(): VoxMindDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { voxmindDesktop?: VoxMindDesktopBridge }).voxmindDesktop;
}

function getIsWindowsDesktop(): boolean {
  const bridge = getDesktopBridge();
  return Boolean(bridge?.isDesktop && bridge?.platform === 'win32');
}

function getHasWindowControls(): boolean {
  return Boolean(getDesktopBridge()?.windowControls);
}

function getServerSnapshot(): boolean {
  return false;
}

/**
 * Custom theme-matched desktop window titlebar for Windows desktop shells.
 *
 * - Under Tauri v2 (`decorations: false`), renders crisp theme-matched native-style
 *   Minimize / Maximize / Close controls on the right and drives window dragging via
 *   `window.voxmindDesktop.windowControls`.
 * - Under Electron (`titleBarStyle: 'hidden'` + `titleBarOverlay`), reserves `144px`
 *   on the right for Electron's native caption overlay buttons.
 */
export function DesktopTitleBar() {
  const showDesktopBar = useSyncExternalStore(
    subscribeNoop,
    getIsWindowsDesktop,
    getServerSnapshot,
  );
  const hasCustomControls = useSyncExternalStore(
    subscribeNoop,
    getHasWindowControls,
    getServerSnapshot,
  );
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (showDesktopBar) {
      document.documentElement.dataset.desktopTitlebar = '1';
    } else {
      delete document.documentElement.dataset.desktopTitlebar;
    }
  }, [showDesktopBar]);

  useEffect(() => {
    if (!hasCustomControls) return;
    const controls = getDesktopBridge()?.windowControls;
    if (!controls) return;
    let active = true;
    if (typeof controls.isMaximized === 'function') {
      void Promise.resolve(controls.isMaximized())
        .then((val) => {
          if (active) setIsMaximized(Boolean(val));
        })
        .catch(() => {});
    }
    const unsub = controls.onMaximizedChange?.((val) => {
      if (active) setIsMaximized(Boolean(val));
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, [hasCustomControls]);

  if (!showDesktopBar) return null;

  const controls = getDesktopBridge()?.windowControls;

  const handleDragMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!controls || e.button !== 0) return;
    if (e.detail >= 2) {
      void controls.toggleMaximize();
      return;
    }
    void controls.startDragging?.();
  };

  return (
    <div
      data-testid="desktop-titlebar"
      className={
        hasCustomControls
          ? 'fixed inset-x-0 top-0 z-[110] flex h-8 select-none items-center justify-between border-b border-line/80 bg-paper text-ink transition-colors'
          : 'desktop-drag-region fixed inset-x-0 top-0 z-[110] flex h-8 select-none items-center gap-2 border-b border-line/80 bg-paper px-3 pr-[144px] text-ink transition-colors'
      }
    >
      <div
        onMouseDown={handleDragMouseDown}
        className="desktop-drag-region flex h-full min-w-0 flex-1 items-center gap-2 px-3"
      >
        <LogoMark bars="compact" className="h-3.5 w-auto shrink-0" />
        <span className="truncate text-[11.5px] font-medium tracking-tight text-muted">
          VoxMind — your reading buddy
        </span>
      </div>

      {hasCustomControls && controls ? (
        <div className="flex h-full shrink-0 items-stretch" data-testid="desktop-window-controls">
          <button
            type="button"
            aria-label="Minimize window"
            title="Minimize"
            onClick={() => void controls.minimize()}
            className="flex h-full w-[46px] items-center justify-center text-ink/80 transition-colors hover:bg-ink/10 hover:text-ink"
          >
            <Minus className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            aria-label={isMaximized ? 'Restore window' : 'Maximize window'}
            title={isMaximized ? 'Restore' : 'Maximize'}
            onClick={() => void controls.toggleMaximize()}
            className="flex h-full w-[46px] items-center justify-center text-ink/80 transition-colors hover:bg-ink/10 hover:text-ink"
          >
            {isMaximized ? (
              <Copy className="h-3 w-3 -scale-x-100" strokeWidth={1.75} />
            ) : (
              <Square className="h-3 w-3" strokeWidth={1.75} />
            )}
          </button>
          <button
            type="button"
            aria-label="Close window"
            title="Close"
            onClick={() => void controls.close()}
            className="flex h-full w-[46px] items-center justify-center text-ink/80 transition-colors hover:bg-[#e81123] hover:text-white"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
