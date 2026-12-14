import { Window } from 'happy-dom';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/layout/Logo', () => ({
  LogoMark: () => createElement('span', { 'data-testid': 'logo-mark' }, 'VM'),
}));

import { DesktopTitleBar } from './DesktopTitleBar';

describe('DesktopTitleBar', () => {
  let domWin: Window;
  const savedGlobals: Record<string, unknown> = {};

  beforeEach(() => {
    domWin = new Window();
    for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent'] as const) {
      savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
      (globalThis as Record<string, unknown>)[key] = (domWin as unknown as Record<string, unknown>)[key];
    }
  });

  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
    await domWin.close();
    for (const [key, val] of Object.entries(savedGlobals)) {
      if (val === undefined) {
        delete (globalThis as Record<string, unknown>)[key];
      } else {
        (globalThis as Record<string, unknown>)[key] = val;
      }
    }
    vi.restoreAllMocks();
  });

  it('renders custom window controls in Tauri mode and invokes minimize/maximize/close', () => {
    const minimize = vi.fn();
    const toggleMaximize = vi.fn();
    const close = vi.fn();
    const startDragging = vi.fn();
    (window as unknown as Record<string, unknown>).voxmindDesktop = {
      isDesktop: true,
      shell: 'tauri',
      platform: 'win32',
      apiBaseUrl: 'http://127.0.0.1:8000',
      windowControls: {
        minimize,
        toggleMaximize,
        close,
        startDragging,
        isMaximized: vi.fn().mockResolvedValue(false),
        onMaximizedChange: vi.fn(() => () => {}),
      },
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    flushSync(() => {
      root.render(createElement(DesktopTitleBar));
    });

    expect(host.querySelector('[data-testid="desktop-titlebar"]')).not.toBeNull();
    const minBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Minimize window"]');
    const maxBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Maximize window"]');
    const closeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Close window"]');
    expect(minBtn).not.toBeNull();
    expect(maxBtn).not.toBeNull();
    expect(closeBtn).not.toBeNull();

    minBtn!.click();
    maxBtn!.click();
    closeBtn!.click();
    expect(minimize).toHaveBeenCalledTimes(1);
    expect(toggleMaximize).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);

    flushSync(() => root.unmount());
  });

  it('omits custom caption buttons under Electron overlay mode', () => {
    (window as unknown as Record<string, unknown>).voxmindDesktop = {
      isDesktop: true,
      shell: 'electron',
      platform: 'win32',
      apiBaseUrl: 'http://127.0.0.1:8000',
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    flushSync(() => {
      root.render(createElement(DesktopTitleBar));
    });

    expect(host.querySelector('[data-testid="desktop-titlebar"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="desktop-window-controls"]')).toBeNull();

    flushSync(() => root.unmount());
  });
});
