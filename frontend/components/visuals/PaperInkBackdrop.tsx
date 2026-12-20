'use client';

/**
 * Ambient WebGL2 Paper-Ink fluid backdrop + randomized full-screen
 * cursor-reactive custom format artwork.
 *
 * Uses zero-dependency WebGL2 (`lib/webgl/fluidInkShader.ts`), caps DPR at 1.5,
 * pauses automatically via IntersectionObserver and `visibilitychange`, and
 * degrades cleanly to a static warm-paper CSS wash when reduced motion is active
 * or WebGL2 is unavailable.
 */

import { useEffect, useRef, useState } from 'react';

import { useMotionDisabled } from '@/components/ui/Motion';
import { DARK_THEMES, resolveThemeName, usePrefs } from '@/lib/stores/prefs';
import {
  createPaperInkProgram,
  THEME_SHADER_PALETTES,
} from '@/lib/webgl/fluidInkShader';
import { cn } from '@/lib/utils/cn';

const TRAIL_SLOTS = 10;

interface TrailImpulse {
  x: number;
  y: number;
  strength: number;
  age: number;
}

interface FloatingIconSpec {
  id: string;
  src: string;
  xPct: number;
  yPct: number;
  sizePx: number;
  depth: number;
  phase: number;
  freqX: number;
  freqY: number;
  baseRotate: number;
  baseOpacity: number;
  softBlur?: boolean;
}

/**
 * 16 scattered custom gradient-tinted PNG icons covering outer, mid, and inner
 * zones across the full canvas so distribution looks organic rather than a ring.
 */
const FLOATING_ICONS: readonly FloatingIconSpec[] = [
  {
    id: 'pdf-1',
    src: '/icons/floating/pdf.png',
    xPct: 7,
    yPct: 14,
    sizePx: 44,
    depth: 1.15,
    phase: 0.3,
    freqX: 0.42,
    freqY: 0.65,
    baseRotate: -12,
    baseOpacity: 0.36,
  },
  {
    id: 'docx-1',
    src: '/icons/floating/docx.png',
    xPct: 19,
    yPct: 26,
    sizePx: 42,
    depth: 0.95,
    phase: 1.4,
    freqX: 0.38,
    freqY: 0.56,
    baseRotate: 9,
    baseOpacity: 0.32,
  },
  {
    id: 'wave-1',
    src: '/icons/floating/wave.png',
    xPct: 31,
    yPct: 12,
    sizePx: 48,
    depth: 0.75,
    phase: 2.2,
    freqX: 0.51,
    freqY: 0.44,
    baseRotate: -5,
    baseOpacity: 0.25,
    softBlur: true,
  },
  {
    id: 'ocr-1',
    src: '/icons/floating/ocr.png',
    xPct: 12,
    yPct: 46,
    sizePx: 38,
    depth: 1.1,
    phase: 3.1,
    freqX: 0.47,
    freqY: 0.72,
    baseRotate: 14,
    baseOpacity: 0.34,
  },
  {
    id: 'pptx-1',
    src: '/icons/floating/pptx.png',
    xPct: 24,
    yPct: 62,
    sizePx: 46,
    depth: 0.85,
    phase: 4.0,
    freqX: 0.35,
    freqY: 0.61,
    baseRotate: -15,
    baseOpacity: 0.28,
    softBlur: true,
  },
  {
    id: 'speaker-1',
    src: '/icons/floating/speaker.png',
    xPct: 8,
    yPct: 78,
    sizePx: 36,
    depth: 1.2,
    phase: 0.8,
    freqX: 0.44,
    freqY: 0.69,
    baseRotate: 11,
    baseOpacity: 0.36,
  },
  {
    id: 'txt-1',
    src: '/icons/floating/txt.png',
    xPct: 28,
    yPct: 86,
    sizePx: 40,
    depth: 0.9,
    phase: 5.2,
    freqX: 0.39,
    freqY: 0.58,
    baseRotate: -8,
    baseOpacity: 0.3,
  },
  {
    id: 'pdf-2',
    src: '/icons/floating/pdf.png',
    xPct: 44,
    yPct: 16,
    sizePx: 32,
    depth: 0.68,
    phase: 1.9,
    freqX: 0.49,
    freqY: 0.52,
    baseRotate: 16,
    baseOpacity: 0.22,
    softBlur: true,
  },
  {
    id: 'txt-2',
    src: '/icons/floating/txt.png',
    xPct: 61,
    yPct: 13,
    sizePx: 36,
    depth: 0.8,
    phase: 2.8,
    freqX: 0.41,
    freqY: 0.63,
    baseRotate: -11,
    baseOpacity: 0.26,
    softBlur: true,
  },
  {
    id: 'pptx-2',
    src: '/icons/floating/pptx.png',
    xPct: 76,
    yPct: 22,
    sizePx: 44,
    depth: 1.05,
    phase: 3.7,
    freqX: 0.46,
    freqY: 0.55,
    baseRotate: 7,
    baseOpacity: 0.34,
  },
  {
    id: 'docx-2',
    src: '/icons/floating/docx.png',
    xPct: 91,
    yPct: 15,
    sizePx: 50,
    depth: 1.25,
    phase: 4.5,
    freqX: 0.36,
    freqY: 0.67,
    baseRotate: -16,
    baseOpacity: 0.36,
  },
  {
    id: 'speaker-2',
    src: '/icons/floating/speaker.png',
    xPct: 69,
    yPct: 44,
    sizePx: 34,
    depth: 0.72,
    phase: 0.6,
    freqX: 0.52,
    freqY: 0.48,
    baseRotate: 12,
    baseOpacity: 0.24,
    softBlur: true,
  },
  {
    id: 'ocr-2',
    src: '/icons/floating/ocr.png',
    xPct: 87,
    yPct: 52,
    sizePx: 44,
    depth: 1.15,
    phase: 2.5,
    freqX: 0.43,
    freqY: 0.62,
    baseRotate: -9,
    baseOpacity: 0.35,
  },
  {
    id: 'pdf-3',
    src: '/icons/floating/pdf.png',
    xPct: 73,
    yPct: 74,
    sizePx: 38,
    depth: 0.92,
    phase: 4.8,
    freqX: 0.48,
    freqY: 0.59,
    baseRotate: 15,
    baseOpacity: 0.31,
  },
  {
    id: 'wave-2',
    src: '/icons/floating/wave.png',
    xPct: 90,
    yPct: 82,
    sizePx: 52,
    depth: 1.22,
    phase: 1.1,
    freqX: 0.37,
    freqY: 0.71,
    baseRotate: -6,
    baseOpacity: 0.36,
  },
  {
    id: 'docx-3',
    src: '/icons/floating/docx.png',
    xPct: 54,
    yPct: 88,
    sizePx: 34,
    depth: 0.7,
    phase: 3.4,
    freqX: 0.45,
    freqY: 0.54,
    baseRotate: 18,
    baseOpacity: 0.23,
    softBlur: true,
  },
];

export function PaperInkBackdrop({
  className,
  showFloatingFormats = true,
}: {
  className?: string;
  showFloatingFormats?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const iconRefs = useRef<Array<HTMLDivElement | null>>([]);
  const disabled = useMotionDisabled();
  const { theme } = usePrefs();
  const resolvedTheme = resolveThemeName(theme);
  const isDarkTheme = DARK_THEMES.has(resolvedTheme);
  const paletteRef = useRef(THEME_SHADER_PALETTES[resolvedTheme]);
  const isDarkRef = useRef(isDarkTheme);
  const [fallbackMode, setFallbackMode] = useState(false);

  useEffect(() => {
    paletteRef.current = THEME_SHADER_PALETTES[resolvedTheme];
    isDarkRef.current = isDarkTheme;
  }, [resolvedTheme, isDarkTheme]);

  useEffect(() => {
    if (disabled || typeof window === 'undefined') return;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });

    let program: WebGLProgram | null = null;
    let buffer: WebGLBuffer | null = null;
    let posLoc = -1;
    let resLoc: WebGLUniformLocation | null = null;
    let timeLoc: WebGLUniformLocation | null = null;
    let mouseLoc: WebGLUniformLocation | null = null;
    let velLoc: WebGLUniformLocation | null = null;
    let trailsLoc: WebGLUniformLocation | null = null;
    let baseLoc: WebGLUniformLocation | null = null;
    let inkALoc: WebGLUniformLocation | null = null;
    let inkBLoc: WebGLUniformLocation | null = null;
    let inkCLoc: WebGLUniformLocation | null = null;
    let washCapLoc: WebGLUniformLocation | null = null;
    let grainLoc: WebGLUniformLocation | null = null;

    if (gl) {
      program = createPaperInkProgram(gl);
      if (program) {
        buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(
          gl.ARRAY_BUFFER,
          new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
          gl.STATIC_DRAW,
        );
        posLoc = gl.getAttribLocation(program, 'aPosition');
        resLoc = gl.getUniformLocation(program, 'uResolution');
        timeLoc = gl.getUniformLocation(program, 'uTime');
        mouseLoc = gl.getUniformLocation(program, 'uMouse');
        velLoc = gl.getUniformLocation(program, 'uVelocity');
        trailsLoc = gl.getUniformLocation(program, 'uTrails[0]');
        baseLoc = gl.getUniformLocation(program, 'uBase');
        inkALoc = gl.getUniformLocation(program, 'uInkA');
        inkBLoc = gl.getUniformLocation(program, 'uInkB');
        inkCLoc = gl.getUniformLocation(program, 'uInkC');
        washCapLoc = gl.getUniformLocation(program, 'uWashCap');
        grainLoc = gl.getUniformLocation(program, 'uGrain');
      }
    }

    if (!gl || !program) {
      const rafFallback = window.requestAnimationFrame(() =>
        setFallbackMode(true),
      );
      if (!showFloatingFormats) {
        return () => window.cancelAnimationFrame(rafFallback);
      }
    }

    const trails: TrailImpulse[] = Array.from({ length: TRAIL_SLOTS }, () => ({
      x: 0.5,
      y: 0.5,
      strength: 0,
      age: 1,
    }));
    const trailBuffer = new Float32Array(TRAIL_SLOTS * 4);
    let trailIndex = 0;

    const pointerTarget = { x: 0.65, y: 0.45 };
    const pointerCurrent = { x: 0.65, y: 0.45 };
    const pointerPrev = { x: 0.65, y: 0.45 };
    const pointerClient = { x: -9999, y: -9999, active: false };
    const velocity = { x: 0, y: 0 };
    let lastTrailDrop = 0;

    // Client-side per-mount jitter + physics state (avoids SSR hydration mismatch)
    const iconState = FLOATING_ICONS.map((spec) => ({
      jitterXPct: (Math.random() - 0.5) * 4.5,
      jitterYPct: (Math.random() - 0.5) * 4.5,
      jitterRot: (Math.random() - 0.5) * 14,
      ox: 0,
      oy: 0,
      rot: spec.baseRotate,
      scale: 1,
      opacity: spec.baseOpacity,
    }));

    const cachedRect = { left: 0, top: 0, width: 1, height: 1 };
    const syncSize = () => {
      const rect = container.getBoundingClientRect();
      cachedRect.left = rect.left;
      cachedRect.top = rect.top;
      cachedRect.width = Math.max(1, rect.width);
      cachedRect.height = Math.max(1, rect.height);
      if (!gl || !program) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const width = Math.max(1, Math.floor(rect.width * dpr));
      const height = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      }
    };
    syncSize();

    const resizeObserver = new ResizeObserver(syncSize);
    resizeObserver.observe(container);

    let inViewport = true;
    let windowFocused = typeof document === 'undefined' ? true : document.hasFocus();
    const intersectionObserver = new IntersectionObserver(
      ([entry]) => {
        inViewport = Boolean(entry?.isIntersecting);
        if (inViewport && !document.hidden && windowFocused) {
          scheduleFrame();
        }
      },
      { threshold: 0.01 },
    );
    intersectionObserver.observe(container);

    let lastInteractionAt = performance.now();
    const onPointerMove = (e: MouseEvent) => {
      const w = cachedRect.width;
      const h = cachedRect.height;
      if (w <= 0 || h <= 0) return;

      lastInteractionAt = performance.now();
      pointerClient.x = e.clientX - cachedRect.left;
      pointerClient.y = e.clientY - cachedRect.top;
      pointerClient.active =
        pointerClient.x >= -40 &&
        pointerClient.x <= w + 40 &&
        pointerClient.y >= -40 &&
        pointerClient.y <= h + 40;

      const nx = (e.clientX - cachedRect.left) / w;
      const ny = 1.0 - (e.clientY - cachedRect.top) / h;
      if (nx < -0.1 || nx > 1.1 || ny < -0.1 || ny > 1.1) return;

      pointerTarget.x = Math.max(0, Math.min(1, nx));
      pointerTarget.y = Math.max(0, Math.min(1, ny));

      const now = lastInteractionAt;
      const dist = Math.hypot(
        pointerTarget.x - pointerPrev.x,
        pointerTarget.y - pointerPrev.y,
      );
      if (now - lastTrailDrop > 32 && dist > 0.008) {
        lastTrailDrop = now;
        trails[trailIndex] = {
          x: pointerTarget.x,
          y: pointerTarget.y,
          strength: Math.min(1.0, dist * 16),
          age: 0,
        };
        trailIndex = (trailIndex + 1) % TRAIL_SLOTS;
      }
    };

    const onPointerLeave = () => {
      pointerClient.active = false;
    };

    window.addEventListener('mousemove', onPointerMove, { passive: true });
    window.addEventListener('scroll', syncSize, { passive: true });
    document.documentElement.addEventListener('mouseleave', onPointerLeave);

    let rafId: number | null = null;
    let lastTimestamp = performance.now();
    let lastDrawAt = 0;
    let elapsed = 0;

    const renderFrame = (now: number) => {
      rafId = null;
      if (!inViewport || document.hidden || !windowFocused) return;

      // Full 60 fps while cursor/trails are active; ~24 fps during idle drift
      // to minimize GPU/iGPU contention with local Ollama & TTS inference.
      const hasActiveTrail = trails.some((tr) => tr.age < 1);
      const isActive = now - lastInteractionAt < 1800 || hasActiveTrail;
      const minFrameMs = isActive ? 14 : 42;
      if (now - lastDrawAt < minFrameMs) {
        scheduleFrame();
        return;
      }
      lastDrawAt = now;

      const dt = Math.min(0.05, (now - lastTimestamp) / 1000);
      lastTimestamp = now;
      elapsed += dt;

      pointerPrev.x = pointerCurrent.x;
      pointerPrev.y = pointerCurrent.y;
      pointerCurrent.x += (pointerTarget.x - pointerCurrent.x) * 0.12;
      pointerCurrent.y += (pointerTarget.y - pointerCurrent.y) * 0.12;
      velocity.x = velocity.x * 0.85 + (pointerCurrent.x - pointerPrev.x) * 6.0;
      velocity.y = velocity.y * 0.85 + (pointerCurrent.y - pointerPrev.y) * 6.0;

      if (gl && program) {
        for (let i = 0; i < TRAIL_SLOTS; i++) {
          const tr = trails[i];
          if (tr.age < 1) {
            tr.age = Math.min(1, tr.age + dt * 0.85);
          }
          trailBuffer[i * 4] = tr.x;
          trailBuffer[i * 4 + 1] = tr.y;
          trailBuffer[i * 4 + 2] = tr.strength;
          trailBuffer[i * 4 + 3] = tr.age;
        }

        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

        gl.uniform2f(resLoc, canvas.width, canvas.height);
        gl.uniform1f(timeLoc, elapsed);
        gl.uniform2f(mouseLoc, pointerCurrent.x, pointerCurrent.y);
        gl.uniform2f(velLoc, velocity.x, velocity.y);
        if (trailsLoc) {
          gl.uniform4fv(trailsLoc, trailBuffer);
        }
        const pal = paletteRef.current;
        if (baseLoc) gl.uniform3fv(baseLoc, pal.base);
        if (inkALoc) gl.uniform3fv(inkALoc, pal.inkA);
        if (inkBLoc) gl.uniform3fv(inkBLoc, pal.inkB);
        if (inkCLoc) gl.uniform3fv(inkCLoc, pal.inkC);
        if (washCapLoc) gl.uniform1f(washCapLoc, pal.washCap);
        if (grainLoc) gl.uniform1f(grainLoc, pal.grain);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      // Randomized Lissajous drift + cursor fluid-wake repulsion for floating icons
      if (showFloatingFormats) {
        const w = cachedRect.width;
        const h = cachedRect.height;
        const radiusPx = 260;
        const opacityScale = isDarkRef.current ? 0.78 : 1;

        for (let i = 0; i < FLOATING_ICONS.length; i++) {
          const el = iconRefs.current[i];
          const spec = FLOATING_ICONS[i];
          const st = iconState[i];
          if (!el || !spec || !st) continue;

          const anchorX = ((spec.xPct + st.jitterXPct) / 100) * w;
          const anchorY = ((spec.yPct + st.jitterYPct) / 100) * h;

          // Gentle organic 2D Lissajous wander
          const driftX =
            Math.cos(elapsed * spec.freqX + spec.phase) * 16 * spec.depth;
          const driftY =
            Math.sin(elapsed * spec.freqY + spec.phase * 1.3) * 18 * spec.depth;

          let targetOx = driftX + (st.jitterXPct / 100) * w;
          let targetOy = driftY + (st.jitterYPct / 100) * h;
          let targetRot =
            spec.baseRotate +
            st.jitterRot +
            Math.sin(elapsed * 0.65 + spec.phase) * 5.0;
          let targetScale = 1;
          let targetOpacity = spec.baseOpacity * opacityScale;

          if (pointerClient.active) {
            const dx = anchorX + driftX - pointerClient.x;
            const dy = anchorY + driftY - pointerClient.y;
            const dist = Math.hypot(dx, dy);
            if (dist < radiusPx) {
              const force = Math.pow(1 - dist / radiusPx, 1.45);
              const inv = dist > 1 ? 1 / dist : 0;
              targetOx +=
                dx * inv * force * 52 * spec.depth + velocity.x * force * 30;
              targetOy +=
                dy * inv * force * 52 * spec.depth - velocity.y * force * 30;
              targetRot += (velocity.x * 22 + dx * inv * 12) * force;
              targetScale = 1 + force * 0.24;
              targetOpacity = Math.min(
                0.84,
                (spec.baseOpacity + force * 0.5) * opacityScale,
              );
            }
          }

          st.ox += (targetOx - st.ox) * 0.11;
          st.oy += (targetOy - st.oy) * 0.11;
          st.rot += (targetRot - st.rot) * 0.11;
          st.scale += (targetScale - st.scale) * 0.12;
          st.opacity += (targetOpacity - st.opacity) * 0.12;

          el.style.transform = `translate3d(calc(-50% + ${st.ox.toFixed(1)}px), calc(-50% + ${st.oy.toFixed(1)}px), 0) scale(${st.scale.toFixed(3)}) rotate(${st.rot.toFixed(2)}deg)`;
          el.style.opacity = st.opacity.toFixed(3);
        }
      }

      scheduleFrame();
    };

    const scheduleFrame = () => {
      if (rafId === null && inViewport && !document.hidden && windowFocused) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    const onVisibilityChange = () => {
      if (!document.hidden && inViewport && windowFocused) {
        lastTimestamp = performance.now();
        scheduleFrame();
      } else if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
    const onWindowFocus = () => {
      windowFocused = true;
      if (!document.hidden && inViewport) {
        lastTimestamp = performance.now();
        scheduleFrame();
      }
    };
    const onWindowBlur = () => {
      windowFocused = false;
      pointerClient.active = false;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('blur', onWindowBlur);

    scheduleFrame();

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('mousemove', onPointerMove);
      window.removeEventListener('scroll', syncSize);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('blur', onWindowBlur);
      document.documentElement.removeEventListener('mouseleave', onPointerLeave);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      if (gl && buffer) gl.deleteBuffer(buffer);
      if (gl && program) gl.deleteProgram(program);
    };
  }, [disabled, showFloatingFormats]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      style={{ background: 'var(--paper)' }}
      className={cn(
        'pointer-events-none absolute inset-0 overflow-hidden',
        !className?.includes('z-') && '-z-10',
        className,
      )}
    >
      {!disabled && !fallbackMode ? (
        <canvas ref={canvasRef} className="block h-full w-full" />
      ) : (
        <div
          className="h-full w-full"
          style={{
            background: isDarkTheme
              ? 'radial-gradient(62% 55% at 76% 24%, rgba(96, 165, 250, 0.12), transparent 70%), radial-gradient(48% 45% at 24% 68%, rgba(52, 211, 153, 0.08), transparent 72%), var(--paper)'
              : 'radial-gradient(62% 55% at 76% 24%, rgba(77, 150, 255, 0.14), transparent 70%), radial-gradient(48% 45% at 24% 68%, rgba(99, 200, 155, 0.12), transparent 72%), var(--paper)',
          }}
        />
      )}

      {/* Randomized scattered custom gradient-tinted document & audio artwork */}
      {showFloatingFormats && (
        <div className="absolute inset-0 hidden sm:block">
          {FLOATING_ICONS.map((item, idx) => (
            <div
              key={item.id}
              ref={(el) => {
                iconRefs.current[idx] = el;
              }}
              style={{
                left: `${item.xPct}%`,
                top: `${item.yPct}%`,
                width: item.sizePx,
                height: item.sizePx,
                backgroundImage: `url(${item.src})`,
                backgroundSize: 'contain',
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'center',
                transform: `translate3d(-50%, -50%, 0) rotate(${item.baseRotate}deg)`,
                opacity: (disabled ? 0.18 : item.baseOpacity) * (isDarkTheme ? 0.78 : 1),
                filter: isDarkTheme
                  ? 'drop-shadow(0 6px 14px rgba(0, 0, 0, 0.32))'
                  : 'drop-shadow(0 6px 14px rgba(42, 42, 50, 0.08))',
              }}
              className={cn(
                'absolute select-none will-change-transform',
                item.softBlur && 'blur-[0.6px]',
              )}
            />
          ))}
        </div>
      )}

      {/* Bottom feather so the fluid paper melts cleanly into the active theme background */}
      <div className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-b from-transparent to-paper" />
    </div>
  );
}
