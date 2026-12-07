'use client';

/**
 * Web Audio AnalyserNode bridge for AudioDock + Companion Orb.
 *
 * Uses a WeakMap keyed by HTMLAudioElement so `createMediaElementSource()` is
 * attached at most once per DOM element (preventing InvalidStateError under
 * React 19 Strict Mode double-effects or re-renders).
 */

export interface AudioFrame {
  /** Smoothed overall normalized loudness energy in [0, 1]. */
  energy: number;
  /** 7 normalized spectral band levels in [0, 1] for live visualizers. */
  bands: readonly number[];
  /** True while actively sampling audio playback. */
  active: boolean;
}

interface AttachedNodes {
  ctx: AudioContext;
  analyser: AnalyserNode;
  data: Uint8Array<ArrayBuffer>;
}

const BAND_COUNT = 7;
const EMPTY_BANDS: readonly number[] = [0, 0, 0, 0, 0, 0, 0];

const attachedElements = new WeakMap<HTMLAudioElement, AttachedNodes>();

let sharedContext: AudioContext | null = null;
let activeElement: HTMLAudioElement | null = null;
let rafId: number | null = null;
let smoothedEnergy = 0;
let gestureUnlockBound = false;
const smoothedBands = new Array<number>(BAND_COUNT).fill(0);

type AudioFrameListener = (frame: AudioFrame) => void;
const listeners = new Set<AudioFrameListener>();

function bindGestureUnlock(): void {
  if (typeof window === 'undefined' || gestureUnlockBound) return;
  gestureUnlockBound = true;

  const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'click'];
  const cleanup = () => {
    for (const evt of events) {
      window.removeEventListener(evt, onGesture);
    }
    gestureUnlockBound = false;
  };
  const onGesture = () => {
    if (!sharedContext) return;
    if (sharedContext.state === 'suspended') {
      void sharedContext
        .resume()
        .then(() => {
          if (sharedContext?.state === 'running') cleanup();
        })
        .catch(() => {});
      return;
    }
    if (sharedContext.state === 'running') {
      cleanup();
    }
  };

  for (const evt of events) {
    window.addEventListener(evt, onGesture, { passive: true });
  }
}

function isUntrustedCrossOriginMedia(audioEl: HTMLAudioElement): boolean {
  const mode = (
    audioEl.crossOrigin ??
    audioEl.getAttribute('crossorigin') ??
    ''
  ).toLowerCase();
  if (mode === 'anonymous' || mode === 'use-credentials') return false;
  const rawSrc =
    audioEl.currentSrc || audioEl.src || audioEl.getAttribute('src') || '';
  if (!rawSrc || rawSrc.startsWith('blob:') || rawSrc.startsWith('data:')) {
    return false;
  }
  try {
    const resolved = new URL(rawSrc, window.location.href);
    return (
      (resolved.protocol === 'http:' || resolved.protocol === 'https:') &&
      resolved.origin !== window.location.origin
    );
  } catch {
    return false;
  }
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function getOrCreateContext(): AudioContext | null {
  if (sharedContext) return sharedContext;
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  sharedContext = new Ctor();
  bindGestureUnlock();
  return sharedContext;
}

/**
 * Attaches an AnalyserNode to an `<audio>` element exactly once.
 * Returns the attached node bundle, or null if Web Audio is unavailable.
 */
export function ensureAudioAnalyser(
  audioEl: HTMLAudioElement | null,
): AttachedNodes | null {
  if (!audioEl || typeof window === 'undefined') return null;

  const existing = attachedElements.get(audioEl);
  if (existing) {
    activeElement = audioEl;
    return existing;
  }

  // Never route an untrusted cross-origin <audio> element through Web Audio
  // without CORS, or Chromium outputs total silence while time advances.
  if (isUntrustedCrossOriginMedia(audioEl)) {
    return null;
  }

  const ctx = getOrCreateContext();
  if (!ctx) return null;

  try {
    const source = ctx.createMediaElementSource(audioEl);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.78;
    source.connect(analyser);
    analyser.connect(ctx.destination);

    const buffer = new ArrayBuffer(analyser.frequencyBinCount);
    const bundle: AttachedNodes = {
      ctx,
      analyser,
      data: new Uint8Array(buffer),
    };
    attachedElements.set(audioEl, bundle);
    activeElement = audioEl;
    return bundle;
  } catch {
    return null;
  }
}

/**
 * Resumes the shared AudioContext during a user gesture so frequency bins stay
 * live instead of silent.
 */
export function resumeAudioAnalyser(audioEl: HTMLAudioElement | null): void {
  const bundle = ensureAudioAnalyser(audioEl);
  if (!bundle) return;
  if (bundle.ctx.state === 'suspended') {
    bindGestureUnlock();
    void bundle.ctx.resume().catch(() => {});
  }
  startLoopIfNeeded();
}

export function notifyAudioPlaybackState(
  audioEl: HTMLAudioElement | null,
  playing: boolean,
): void {
  if (audioEl) {
    activeElement = audioEl;
  }
  if (playing) {
    resumeAudioAnalyser(audioEl);
  } else {
    startLoopIfNeeded();
  }
}

function emitFrame(active: boolean): void {
  const frame: AudioFrame = {
    energy: smoothedEnergy,
    bands: smoothedBands.slice(),
    active,
  };
  listeners.forEach((listener) => listener(frame));
}

function step(): void {
  rafId = null;
  if (listeners.size === 0) return;

  const el = activeElement;
  const bundle = el ? attachedElements.get(el) : undefined;
  const isPlaying = Boolean(
    el && bundle && !el.paused && !el.ended && bundle.ctx.state === 'running',
  );

  if (isPlaying && bundle) {
    bundle.analyser.getByteFrequencyData(bundle.data);
    const binCount = bundle.data.length;
    // Focus on speech-rich lower-to-mid bins (~first 70% of FFT spectrum)
    const usableBins = Math.max(BAND_COUNT, Math.floor(binCount * 0.72));
    const binsPerBand = Math.max(1, Math.floor(usableBins / BAND_COUNT));

    let total = 0;
    for (let b = 0; b < BAND_COUNT; b++) {
      let sum = 0;
      const start = b * binsPerBand;
      const end = Math.min(usableBins, start + binsPerBand);
      for (let i = start; i < end; i++) {
        sum += bundle.data[i] ?? 0;
      }
      const raw = sum / Math.max(1, end - start) / 255;
      const boosted = Math.min(1, Math.pow(raw, 0.85) * 1.25);
      smoothedBands[b] = (smoothedBands[b] ?? 0) * 0.62 + boosted * 0.38;
      total += smoothedBands[b] ?? 0;
    }

    const avgEnergy = total / BAND_COUNT;
    smoothedEnergy = smoothedEnergy * 0.65 + avgEnergy * 0.35;
    emitFrame(true);
    rafId = window.requestAnimationFrame(step);
    return;
  }

  // Smoothly decay down to zero when paused, then stop the RAF loop.
  smoothedEnergy *= 0.8;
  let remaining = smoothedEnergy;
  for (let b = 0; b < BAND_COUNT; b++) {
    smoothedBands[b] = (smoothedBands[b] ?? 0) * 0.78;
    remaining += smoothedBands[b] ?? 0;
  }

  if (remaining > 0.015) {
    emitFrame(false);
    rafId = window.requestAnimationFrame(step);
  } else {
    smoothedEnergy = 0;
    smoothedBands.fill(0);
    emitFrame(false);
  }
}

function startLoopIfNeeded(): void {
  if (typeof window === 'undefined' || listeners.size === 0 || rafId !== null) {
    return;
  }
  rafId = window.requestAnimationFrame(step);
}

/**
 * Subscribe to smoothed RMS audio energy & 7 frequency bands without React state
 * churn inside AudioDock.
 */
export function subscribeAudioEnergy(listener: AudioFrameListener): () => void {
  listeners.add(listener);
  listener({
    energy: smoothedEnergy,
    bands: smoothedEnergy > 0 ? smoothedBands.slice() : EMPTY_BANDS,
    active: Boolean(activeElement && !activeElement.paused),
  });
  startLoopIfNeeded();

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && rafId !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };
}

/** Helper exposed for unit tests and diagnostics. */
export function hasAttachedAudioElement(audioEl: HTMLAudioElement): boolean {
  return attachedElements.has(audioEl);
}
