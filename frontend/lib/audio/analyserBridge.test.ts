/** @vitest-environment happy-dom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Relative, not `@/` — vitest runs without Next's path aliases.
import {
  ensureAudioAnalyser,
  hasAttachedAudioElement,
  subscribeAudioEnergy,
} from './analyserBridge';

describe('analyserBridge', () => {
  const originalAudioContext = window.AudioContext;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: originalAudioContext,
    });
  });

  it('attaches createMediaElementSource at most once per audio element (React Strict Mode safe)', () => {
    const createMediaElementSource = vi.fn(() => ({
      connect: vi.fn(),
    }));
    const createAnalyser = vi.fn(() => ({
      fftSize: 128,
      smoothingTimeConstant: 0.78,
      frequencyBinCount: 64,
      connect: vi.fn(),
      getByteFrequencyData: vi.fn(),
    }));

    class MockAudioContext {
      state = 'running';
      destination = {};
      createMediaElementSource = createMediaElementSource;
      createAnalyser = createAnalyser;
      resume = vi.fn().mockResolvedValue(undefined);
    }

    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: MockAudioContext,
    });

    const audioEl = document.createElement('audio');

    const first = ensureAudioAnalyser(audioEl);
    const second = ensureAudioAnalyser(audioEl);

    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(hasAttachedAudioElement(audioEl)).toBe(true);
    expect(createMediaElementSource).toHaveBeenCalledTimes(1);
  });

  it('subscribes and emits initial zeroed frame cleanly without AudioContext', () => {
    const received: number[] = [];
    const unsubscribe = subscribeAudioEnergy((frame) => {
      received.push(frame.energy);
      expect(frame.bands).toHaveLength(7);
    });
    expect(received).toEqual([0]);
    unsubscribe();
  });

  it('skips createMediaElementSource for cross-origin media lacking crossOrigin=anonymous and attaches when set', async () => {
    vi.resetModules();
    const bridge = await import('./analyserBridge');

    const createMediaElementSource = vi.fn(() => ({
      connect: vi.fn(),
    }));
    const createAnalyser = vi.fn(() => ({
      fftSize: 128,
      smoothingTimeConstant: 0.78,
      frequencyBinCount: 64,
      connect: vi.fn(),
      getByteFrequencyData: vi.fn(),
    }));
    const resume = vi.fn().mockResolvedValue(undefined);

    class MockAudioContext {
      state = 'suspended';
      destination = {};
      createMediaElementSource = createMediaElementSource;
      createAnalyser = createAnalyser;
      resume = resume;
    }

    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: MockAudioContext,
    });

    const untrusted = document.createElement('audio');
    untrusted.src = 'http://127.0.0.1:8000/api/files/2/audio?mode=full_text&mt=tok';
    expect(bridge.ensureAudioAnalyser(untrusted)).toBeNull();
    expect(createMediaElementSource).not.toHaveBeenCalled();

    const corsReady = document.createElement('audio');
    corsReady.crossOrigin = 'anonymous';
    corsReady.src = 'http://127.0.0.1:8000/api/files/2/audio?mode=full_text&mt=tok';
    expect(bridge.ensureAudioAnalyser(corsReady)).not.toBeNull();
    expect(createMediaElementSource).toHaveBeenCalledTimes(1);

    // Suspended AudioContext created during background auto-play should resume on first gesture.
    window.dispatchEvent(new Event('pointerdown'));
    expect(resume).toHaveBeenCalledTimes(1);
  });
});
