/** @vitest-environment happy-dom */

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const STORAGE_KEY = 'voxmind.prefs.v1';

describe('prefs store theme hydration', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.resetModules();
  });

  it('hydrates persisted dark theme synchronously for usePrefs consumers and notifies on initPrefs', async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ theme: 'midnight', readingFont: 'serif' }),
    );

    const { initPrefs, setPref, usePrefs } = await import('./prefs');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    function Probe() {
      const { theme, readingFont } = usePrefs();
      return React.createElement('span', { 'data-testid': 'probe' }, `${theme}:${readingFont}`);
    }

    await act(async () => {
      root.render(React.createElement(Probe));
    });
    expect(host.textContent).toBe('midnight:serif');

    // Simulates localStorage changing externally before initPrefs re-runs
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ theme: 'nord', readingFont: 'sans' }),
    );
    await act(async () => {
      initPrefs();
    });
    expect(host.textContent).toBe('nord:sans');
    expect(document.documentElement.dataset.theme).toBe('nord');

    await act(async () => {
      setPref('theme', 'dark');
    });
    expect(host.textContent).toBe('dark:sans');
    expect(document.documentElement.dataset.theme).toBe('dark');

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('defaults autoSignOutHours to 0 and deduplicates theme IPC calls across non-theme writes', async () => {
    vi.useFakeTimers();
    const setThemeSpy = vi.fn().mockResolvedValue(true);
    (window as Window & { voxmindDesktop?: { setTheme?: (t: string) => Promise<boolean> } }).voxmindDesktop = {
      setTheme: setThemeSpy,
    };
    const { initPrefs, setPref, usePrefs } = await import('./prefs');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    let capturedHours = -1;
    function Probe() {
      const p = usePrefs();
      capturedHours = p.autoSignOutHours;
      return React.createElement('span', null, String(p.autoSignOutHours));
    }

    await act(async () => {
      root.render(React.createElement(Probe));
      initPrefs();
      vi.advanceTimersByTime(300);
    });
    expect(capturedHours).toBe(0);
    expect(setThemeSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      setPref('audioVolume', 0.4);
      setPref('audioVolume', 0.6);
      setPref('autoSignOutHours', 8);
      vi.advanceTimersByTime(300);
    });
    expect(capturedHours).toBe(8);
    expect(setThemeSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      setPref('readAlongHighlightColor', 'violet');
    });
    expect(document.documentElement.dataset.readHighlight).toBe('violet');

    delete (window as Window & { voxmindDesktop?: unknown }).voxmindDesktop;
    vi.useRealTimers();
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('defaults readAlongHighlightColor to blue', async () => {
    const { initPrefs, usePrefs } = await import('./prefs');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    let hlColor = '';
    function Probe() {
      hlColor = usePrefs().readAlongHighlightColor;
      return React.createElement('span', null, hlColor);
    }
    await act(async () => {
      root.render(React.createElement(Probe));
      initPrefs();
    });
    expect(hlColor).toBe('blue');
    expect(document.documentElement.dataset.readHighlight).toBe('blue');
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});
