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
 * It is `aria-hidden` throughout: its state is always ALSO conveyed in adjacent
 * text, so announcing it would just repeat that in a form nobody can act on.
 *
 * Under reduced motion every animation stops and mood is carried by colour and
 * eye shape alone — which is why no mood depends on movement to be legible.
 */

import { motion, useReducedMotion } from 'motion/react';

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
}

export function Companion({
  mood = 'idle',
  size = 'md',
  className,
}: CompanionProps) {
  const reduceMotion = useReducedMotion();
  const px = SIZE_PX[size];
  const fill = BODY_FILL[mood];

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
      aria-hidden="true"
      className={cn('relative shrink-0 select-none', className)}
      style={{ width: px, height: px }}
    >
      {/* Thinking: three sunny dots bobbing above the orb. */}
      {mood === 'thinking' && <ThinkingDots size={px} reduceMotion={!!reduceMotion} />}

      <motion.svg
        viewBox="0 0 100 100"
        width={px}
        height={px}
        role="presentation"
        {...float}
      >
        {/* Soft halo — the only glow in the system, and only on the orb. */}
        <circle cx="50" cy="52" r="46" fill={fill} opacity={0.14} />
        <motion.circle
          cx="50"
          cy="50"
          r="38"
          fill={fill}
          animate={
            mood === 'listening' && !reduceMotion
              ? { scale: [1, 1.045, 1] }
              : { scale: 1 }
          }
          transition={
            mood === 'listening' && !reduceMotion
              ? { duration: 1.1, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.3 }
          }
          style={{ transformOrigin: '50px 50px' }}
        />
        <Eyes mood={mood} reduceMotion={!!reduceMotion} />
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
