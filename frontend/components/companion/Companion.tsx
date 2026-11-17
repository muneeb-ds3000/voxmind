'use client';

/**
 * The companion orb (brief §2.5).
 *
 * A state indicator, not decoration — it must always express something true
 * about the system. Rules the rest of the app has to honour:
 *   - ONE orb per screen, maximum.
 *   - Never over content, never blocking text.
 *   - Absent entirely from security screens (login, signup, OTP, reset). A
 *     cartoon face during a password reset undercuts the trust those screens
 *     need. That restraint is the point, not an oversight.
 *
 * Layer 5 upgrades:
 *   - Zero-rerender pointer eye tracking (`sm`..`xl` on fine pointers)
 *   - Live Web Audio `AnalyserNode` halo & breathing reactivity when
 *     `mood === 'listening'` (or driven by optional `audioEnergy` prop for demos)
 */

import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef } from 'react';

import { subscribeAudioEnergy } from '@/lib/audio/analyserBridge';
import { cn } from '@/lib/utils/cn';

export type CompanionMood =
  | 'idle'       // waiting — the default
  | 'thinking'   // any job running
  | 'happy'      // completion, success
  | 'reading'    // text extraction specifically
  | 'listening'  // audio playing
  | 'concerned'  // error / failed
  | 'resting';   // empty states, logged out, unavailable

export type CompanionSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

const SIZE_PX: Record<CompanionSize, number> = {
  xs: 32,   // inline, nav
  sm: 52,
  md: 80,
  lg: 110,
  xl: 150,  // landing hero only
};

/** Body colour per mood. Mint for success, coral-tinted for error, grey at rest. */
const BODY_FILL: Record<CompanionMood, string> = {
  idle: 'var(--blue)',
  thinking: 'var(--blue)',
  happy: 'var(--mint)',
  reading: 'var(--blue)',
  listening: 'var(--blue)',
  concerned: '#F79A9A',
  resting: '#A8B4C4',
};

interface CompanionProps {
  mood?: CompanionMood;
  size?: CompanionSize;
  className?: string;
  /** Optional normalized audio loudness [0..1] override for showcase previews. */
  audioEnergy?: number;
}

export function Companion({
  mood = 'idle',
  size = 'md',
  className,
  audioEnergy,
}: CompanionProps) {
  const reduceMotion = useReducedMotion();
  const px = SIZE_PX[size];
  const fill = BODY_FILL[mood];

  const rootRef = useRef<HTMLDivElement>(null);
  const haloRef = useRef<SVGCircleElement>(null);
  const bodyRef = useRef<SVGCircleElement>(null);
  const eyeTrackRef = useRef<SVGGElement>(null);

  // Subtle pointer eye-tracking (zero React re-renders via RAF lerp)
  useEffect(() => {
    if (
      reduceMotion ||
      size === 'xs' ||
      mood === 'resting' ||
      mood === 'happy' ||
      mood === 'reading' ||
      typeof window === 'undefined'
    ) {
      if (eyeTrackRef.current) {
        eyeTrackRef.current.removeAttribute('transform');
      }
      return;
    }
    if (!window.matchMedia('(pointer: fine)').matches) return;

    const target = { x: 0, y: 0 };
    const current = { x: 0, y: 0 };
    let rafId: number | null = null;

    const tick = () => {
      rafId = null;
      const g = eyeTrackRef.current;
      if (!g) return;
      const dx = target.x - current.x;
      const dy = target.y - current.y;
      current.x += dx * 0.14;
      current.y += dy * 0.14;
      g.setAttribute(
        'transform',
        `translate(${current.x.toFixed(2)}, ${current.y.toFixed(2)})`,
      );
      if (Math.hypot(dx, dy) > 0.04) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const schedule = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const onMove = (e: MouseEvent) => {
      const el = rootRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const vx = e.clientX - cx;
      const vy = e.clientY - cy;
      const dist = Math.hypot(vx, vy);
      const maxPull = 3.1;
      const factor = dist > 1 ? Math.min(1, dist / 260) : 0;
      target.x = dist > 1 ? (vx / dist) * maxPull * factor : 0;
      target.y = dist > 1 ? (vy / dist) * maxPull * factor : 0;
      schedule();
    };

    const onLeave = () => {
      target.x = 0;
      target.y = 0;
      schedule();
    };

    window.addEventListener('mousemove', onMove, { passive: true });
    document.documentElement.addEventListener('mouseleave', onLeave);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('mousemove', onMove);
      document.documentElement.removeEventListener('mouseleave', onLeave);
    };
  }, [reduceMotion, size, mood]);

  // Apply explicit demo energy prop (e.g. HeroXRayShowcase Stage 05)
  useEffect(() => {
    if (audioEnergy === undefined || reduceMotion) return;
    const clamped = Math.max(0, Math.min(1, audioEnergy));
    if (haloRef.current) {
      haloRef.current.setAttribute('r', (44 + clamped * 6).toFixed(2));
      haloRef.current.setAttribute('opacity', (0.14 + clamped * 0.24).toFixed(3));
    }
    if (bodyRef.current) {
      const scale = 1 + clamped * 0.06;
      bodyRef.current.style.transform = `scale(${scale.toFixed(3)})`;
    }
  }, [audioEnergy, reduceMotion]);

  // Live Web Audio AnalyserNode pulse when `mood === 'listening'` in app
  useEffect(() => {
    if (reduceMotion || mood !== 'listening' || audioEnergy !== undefined) {
      if (audioEnergy === undefined) {
        if (haloRef.current) {
          haloRef.current.setAttribute('r', '46');
          haloRef.current.setAttribute('opacity', '0.14');
        }
        if (bodyRef.current) {
          bodyRef.current.style.transform = '';
        }
      }
      return;
    }

    return subscribeAudioEnergy((frame) => {
      if (haloRef.current) {
        const radius = frame.active ? 44 + frame.energy * 6.5 : 46;
        const opacity = frame.active ? 0.15 + frame.energy * 0.26 : 0.14;
        haloRef.current.setAttribute('r', radius.toFixed(2));
        haloRef.current.setAttribute('opacity', opacity.toFixed(3));
      }
      if (bodyRef.current) {
        const scale = frame.active ? 1 + frame.energy * 0.065 : 1;
        bodyRef.current.style.transform = frame.active
          ? `scale(${scale.toFixed(3)})`
          : '';
      }
    });
  }, [reduceMotion, mood, audioEnergy]);

  // The float loop. Disabled under reduced motion; also skipped at xs, where a
  // 32px orb bobbing in the nav is noise rather than personality.
  const float =
    reduceMotion || size === 'xs'
      ? {}
      : {
          animate: { y: [0, -6, 0] },
          transition: {
            duration: 3,
            repeat: Infinity,
            ease: 'easeInOut' as const,
          },
        };

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className={cn('relative shrink-0 select-none', className)}
      style={{ width: px, height: px }}
    >
      {/* Thinking: three sunny dots bobbing above the orb. */}
      {mood === 'thinking' && (
        <ThinkingDots size={px} reduceMotion={!!reduceMotion} />
      )}

      <motion.svg
        viewBox="0 0 100 100"
        width={px}
        height={px}
        role="presentation"
        {...float}
      >
        {/* Soft halo — the only glow in the system, and only on the orb. */}
        <circle ref={haloRef} cx="50" cy="52" r="46" fill={fill} opacity={0.14} />
        <motion.circle
          ref={bodyRef}
          cx="50"
          cy="50"
          r="38"
          fill={fill}
          animate={
            mood === 'listening' && !reduceMotion && audioEnergy === undefined
              ? { scale: [1, 1.03, 1] }
              : { scale: 1 }
          }
          transition={
            mood === 'listening' && !reduceMotion && audioEnergy === undefined
              ? { duration: 1.4, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.25 }
          }
          style={{ transformOrigin: '50px 50px' }}
        />
        <g ref={eyeTrackRef}>
          <Eyes mood={mood} reduceMotion={!!reduceMotion} />
        </g>
      </motion.svg>
    </div>
  );
}

/* ==========================================================================
   Eyes — the part that actually carries the mood without motion.
   ========================================================================== */
function Eyes({
  mood,
  reduceMotion,
}: {
  mood: CompanionMood;
  reduceMotion: boolean;
}) {
  const white = '#FFFFFF';

  // Closed: a resting orb has its eyes shut, which reads instantly at any size.
  if (mood === 'resting') {
    return (
      <g stroke={white} strokeWidth="4" strokeLinecap="round" fill="none">
        <path d="M31 50 q7 6 14 0" />
        <path d="M55 50 q7 6 14 0" />
      </g>
    );
  }

  // Happy: eyes curve UP. The inverse of resting, and unmistakable.
  if (mood === 'happy') {
    return (
      <g stroke={white} strokeWidth="4.5" strokeLinecap="round" fill="none">
        <path d="M31 52 q7 -8 14 0" />
        <path d="M55 52 q7 -8 14 0" />
      </g>
    );
  }

  // Concerned: lowered, slightly smaller, with a downturned brow.
  if (mood === 'concerned') {
    return (
      <g fill={white}>
        <circle cx="38" cy="54" r="4.5" />
        <circle cx="62" cy="54" r="4.5" />
        <g stroke={white} strokeWidth="3" strokeLinecap="round" fill="none" opacity={0.85}>
          <path d="M32 44 q6 -3 12 -1" />
          <path d="M68 44 q-6 -3 -12 -1" />
        </g>
      </g>
    );
  }

  // Reading: pupils track left -> right, slowly. Under reduced motion they sit
  // still and the mood is carried by the label beside the orb instead.
  if (mood === 'reading') {
    const track = reduceMotion
      ? {}
      : {
          animate: { x: [-3.5, 3.5, -3.5] },
          transition: { duration: 2.6, repeat: Infinity, ease: 'easeInOut' as const },
        };
    return (
      <g fill={white}>
        <circle cx="38" cy="50" r="6" opacity={0.35} />
        <circle cx="62" cy="50" r="6" opacity={0.35} />
        <motion.g {...track}>
          <circle cx="38" cy="50" r="4" />
          <circle cx="62" cy="50" r="4" />
        </motion.g>
      </g>
    );
  }

  // idle / thinking / listening: open eyes with an occasional blink.
  const blink = reduceMotion
    ? {}
    : {
        animate: { scaleY: [1, 1, 0.1, 1] },
        transition: {
          duration: 4,
          times: [0, 0.92, 0.96, 1],
          repeat: Infinity,
          ease: 'easeInOut' as const,
        },
      };

  return (
    <motion.g fill={white} style={{ transformOrigin: '50px 50px' }} {...blink}>
      <circle cx="38" cy="50" r="5" />
      <circle cx="62" cy="50" r="5" />
    </motion.g>
  );
}

/* ==========================================================================
   Thinking dots
   ========================================================================== */
function ThinkingDots({ size, reduceMotion }: { size: number; reduceMotion: boolean }) {
  const dot = Math.max(4, Math.round(size * 0.075));

  return (
    <div
      className="absolute inset-x-0 flex justify-center gap-1"
      style={{ top: -dot * 2.2 }}
    >
      {[0, 1, 2].map((index) => (
        <motion.span
          key={index}
          className="block rounded-full bg-sunny"
          style={{ width: dot, height: dot }}
          animate={reduceMotion ? { opacity: 1 } : { y: [0, -dot * 0.9, 0] }}
          transition={
            reduceMotion
              ? { duration: 0 }
              : {
                  duration: 0.9,
                  repeat: Infinity,
                  ease: 'easeInOut',
                  delay: index * 0.12,
                }
          }
        />
      ))}
    </div>
  );
}
