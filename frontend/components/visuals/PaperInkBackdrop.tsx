'use client';

/**
 * Ambient WebGL2 Paper-Ink fluid backdrop for the `(public)` hero.
 *
 * Uses zero-dependency WebGL2 (`lib/webgl/fluidInkShader.ts`), caps DPR at 1.5,
 * pauses automatically via IntersectionObserver and `visibilitychange`, and
 * degrades cleanly to a static warm-paper CSS wash when reduced motion is active
 * or WebGL2 is unavailable.
 */

import { useEffect, useRef, useState } from 'react';

import { useMotionDisabled } from '@/components/ui/Motion';
import { createPaperInkProgram } from '@/lib/webgl/fluidInkShader';
import { cn } from '@/lib/utils/cn';

const TRAIL_SLOTS = 10;

interface TrailImpulse {
  x: number;
  y: number;
  strength: number;
  age: number;
}

export function PaperInkBackdrop({ className }: { className?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const disabled = useMotionDisabled();
  const [fallbackMode, setFallbackMode] = useState(false);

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
    if (!gl) {
      const raf = window.requestAnimationFrame(() => setFallbackMode(true));
      return () => window.cancelAnimationFrame(raf);
    }

    const program = createPaperInkProgram(gl);
    if (!program) {
      const raf = window.requestAnimationFrame(() => setFallbackMode(true));
      return () => window.cancelAnimationFrame(raf);
    }

    // Full-screen triangle strip quad (-1..1)
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(program, 'aPosition');
    const resLoc = gl.getUniformLocation(program, 'uResolution');
    const timeLoc = gl.getUniformLocation(program, 'uTime');
    const mouseLoc = gl.getUniformLocation(program, 'uMouse');
    const velLoc = gl.getUniformLocation(program, 'uVelocity');
    const trailsLoc = gl.getUniformLocation(program, 'uTrails[0]');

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
    const velocity = { x: 0, y: 0 };
    let lastTrailDrop = 0;

    const syncSize = () => {
      const rect = container.getBoundingClientRect();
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
    const intersectionObserver = new IntersectionObserver(
      ([entry]) => {
        inViewport = Boolean(entry?.isIntersecting);
        if (inViewport && !document.hidden) {
          scheduleFrame();
        }
      },
      { threshold: 0.01 },
    );
    intersectionObserver.observe(container);

    const onPointerMove = (e: MouseEvent) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = 1.0 - (e.clientY - rect.top) / rect.height;
      if (nx < -0.1 || nx > 1.1 || ny < -0.1 || ny > 1.1) return;

      pointerTarget.x = Math.max(0, Math.min(1, nx));
      pointerTarget.y = Math.max(0, Math.min(1, ny));

      const now = performance.now();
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
    window.addEventListener('mousemove', onPointerMove, { passive: true });

    let rafId: number | null = null;
    let lastTimestamp = performance.now();
    let elapsed = 0;

    const renderFrame = (now: number) => {
      rafId = null;
      if (!inViewport || document.hidden) return;

      const dt = Math.min(0.05, (now - lastTimestamp) / 1000);
      lastTimestamp = now;
      elapsed += dt;

      // Smooth damped pointer & velocity
      pointerPrev.x = pointerCurrent.x;
      pointerPrev.y = pointerCurrent.y;
      pointerCurrent.x += (pointerTarget.x - pointerCurrent.x) * 0.12;
      pointerCurrent.y += (pointerTarget.y - pointerCurrent.y) * 0.12;
      velocity.x = velocity.x * 0.85 + (pointerCurrent.x - pointerPrev.x) * 6.0;
      velocity.y = velocity.y * 0.85 + (pointerCurrent.y - pointerPrev.y) * 6.0;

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

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      scheduleFrame();
    };

    const scheduleFrame = () => {
      if (rafId === null && inViewport && !document.hidden) {
        lastTimestamp = performance.now();
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    const onVisibilityChange = () => {
      if (!document.hidden && inViewport) {
        scheduleFrame();
      } else if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    scheduleFrame();

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('mousemove', onPointerMove);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      if (buffer) gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    };
  }, [disabled]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className={cn('pointer-events-none absolute inset-0 -z-10 overflow-hidden', className)}
    >
      {!disabled && !fallbackMode ? (
        <canvas ref={canvasRef} className="block h-full w-full" />
      ) : (
        <div
          className="h-full w-full"
          style={{
            background:
              'radial-gradient(62% 55% at 76% 24%, rgba(77, 150, 255, 0.14), transparent 70%), radial-gradient(48% 45% at 24% 68%, rgba(99, 200, 155, 0.12), transparent 72%), var(--paper)',
          }}
        />
      )}
      {/* Bottom feather so the fluid paper melts invisibly into #FFFDF7 */}
      <div className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-b from-transparent to-paper" />
    </div>
  );
}
