/** @vitest-environment happy-dom */

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DiagramContextMenu,
  type DiagramContextMenuState,
} from './DiagramContextMenu';

describe('DiagramContextMenu viewport clamping', () => {
  const origInnerHeight = window.innerHeight;
  const origInnerWidth = window.innerWidth;
  const origGetBoundingClientRect = Element.prototype.getBoundingClientRect;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 720 });
    Element.prototype.getBoundingClientRect = function mockRect(this: Element) {
      if (this.getAttribute('role') === 'menu') {
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 224,
          bottom: 510,
          width: 224,
          height: 510,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return origGetBoundingClientRect.call(this);
    };
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight });
    Element.prototype.getBoundingClientRect = origGetBoundingClientRect;
    document.body.innerHTML = '';
  });

  it('clamps node context menu inside viewport when right-clicking near bottom edge', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    const menuState: DiagramContextMenuState = {
      kind: 'node',
      screenX: 1200,
      screenY: 640,
      flowPos: { x: 400, y: 500 },
      targetId: 'cond-1',
    };

    const noop = vi.fn();

    await act(async () => {
      root.render(
        React.createElement(DiagramContextMenu, {
          menu: menuState,
          locked: false,
          hasCopiedNode: false,
          bendMode: 'polyline',
          hasWaypoints: false,
          onClose: noop,
          onDelete: noop,
          onCut: noop,
          onCopy: noop,
          onPasteAtCursor: noop,
          onDuplicate: noop,
          onCopyAsImage: noop,
          onCopyAsSvg: noop,
          onToggleLock: noop,
          onSetDefaultStyle: noop,
          onZOrder: noop,
          onReverse: noop,
          onAddWaypoint: noop,
          onClearWaypoints: noop,
          onChangeBendMode: noop,
          onEditStyle: noop,
          onEditText: noop,
          onAddToScratchpad: noop,
          onSelectAll: noop,
          onFitView: noop,
        }),
      );
    });

    const menuEl = document.body.querySelector('[role="menu"]') as HTMLElement | null;
    expect(menuEl).not.toBeNull();
    const top = parseInt(menuEl!.style.top, 10);
    const left = parseInt(menuEl!.style.left, 10);
    // Entire 510px tall menu fits strictly inside the 720px viewport with >= 8px margin
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top + 510).toBeLessThanOrEqual(720 - 8);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + 224).toBeLessThanOrEqual(1280 - 8);

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});
