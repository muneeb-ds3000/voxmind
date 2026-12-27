/** @vitest-environment happy-dom */

import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Modal } from './Modal';

function TypingModalHarness({ onDismiss }: { onDismiss: () => void }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  return (
    <Modal
      open
      // Deliberately pass a fresh inline callback on every render (like PasteTextModal
      // and Settings confirm dialogs) to verify Modal never steals input focus.
      onClose={() => onDismiss()}
      title="Write or paste"
    >
      <input
        data-testid="modal-title-input"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <textarea
        data-testid="modal-body-textarea"
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
    </Modal>
  );
}

function setNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const proto = Object.getPrototypeOf(el) as
    | HTMLInputElement
    | HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Modal focus retention', () => {
  let host: HTMLDivElement | null = null;
  let root: ReturnType<typeof createRoot> | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('keeps focus inside textarea and input across controlled re-renders with inline onClose', () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const onDismiss = vi.fn();

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    act(() => {
      root?.render(<TypingModalHarness onDismiss={onDismiss} />);
    });

    const textarea = document.querySelector(
      '[data-testid="modal-body-textarea"]',
    ) as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();

    act(() => {
      textarea.focus();
    });
    expect(document.activeElement).toBe(textarea);

    act(() => {
      setNativeValue(textarea, 'H');
    });
    expect(document.activeElement).toBe(textarea);

    act(() => {
      setNativeValue(textarea, 'Hello VoxMind');
    });
    expect(document.activeElement).toBe(textarea);
    expect(textarea.value).toBe('Hello VoxMind');

    const titleInput = document.querySelector(
      '[data-testid="modal-title-input"]',
    ) as HTMLInputElement;
    act(() => {
      titleInput.focus();
      setNativeValue(titleInput, 'Lecture Notes');
    });
    expect(document.activeElement).toBe(titleInput);
    expect(titleInput.value).toBe('Lecture Notes');

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
