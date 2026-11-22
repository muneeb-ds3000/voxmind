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
});
