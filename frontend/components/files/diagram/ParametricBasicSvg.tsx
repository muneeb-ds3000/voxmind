'use client';

import type { ReactNode } from 'react';

interface ParametricBasicSvgProps {
  shapeId: string;
  effectiveFill: string;
  stroke: string;
  headerFill: string;
  strokeWidth: number;
  strokeDasharray?: string;
  preserveAspectRatio?: string;
  className: string;
  gradientDef?: ReactNode;
}

/**
 * Crisp parametric SVG silhouettes for `arrow.*`, `basic.*`, and `cs.*` shapes.
 * Returns `null` for non-basic IDs so `ParametricShapeSvg` handles its own switches.
 */
export function ParametricBasicSvg({
  shapeId,
  effectiveFill,
  stroke,
  headerFill,
  strokeWidth,
  strokeDasharray,
  preserveAspectRatio = 'none',
  className,
  gradientDef,
}: ParametricBasicSvgProps) {
  const ve = 'non-scaling-stroke' as const;
  const common = {
    stroke,
    strokeWidth,
    strokeDasharray,
    vectorEffect: ve,
    strokeLinejoin: 'round' as const,
    strokeLinecap: 'round' as const,
  };
  const arrowCommon = {
    ...common,
    strokeWidth: Math.max(2.5, strokeWidth + 0.6),
  };

  switch (shapeId) {
    // =========================================================================
    // Arrows (clean geometric open, filled, block, curved, elbow, cycle)
    // =========================================================================
    case 'arrow.line':
      return (
        <svg viewBox="0 0 120 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <line x1="10" y1="20" x2="110" y2="20" {...arrowCommon} />
        </svg>
      );

    case 'arrow.dashed_right':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <line x1="10" y1="30" x2="80" y2="30" stroke={stroke} strokeWidth={arrowCommon.strokeWidth} strokeDasharray="6 4" vectorEffect={ve} strokeLinecap="round" />
          <polygon points="110,30 78,12 78,48" fill={stroke} {...common} />
        </svg>
      );

    case 'arrow.right':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path d="M 10 30 L 106 30 M 78 10 L 106 30 L 78 50" fill="none" {...arrowCommon} />
        </svg>
      );

    case 'arrow.left':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path d="M 110 30 L 14 30 M 42 10 L 14 30 L 42 50" fill="none" {...arrowCommon} />
        </svg>
      );

    case 'arrow.up':
      return (
        <svg viewBox="0 0 60 120" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path d="M 30 110 L 30 14 M 10 42 L 30 14 L 50 42" fill="none" {...arrowCommon} />
        </svg>
      );

    case 'arrow.down':
      return (
        <svg viewBox="0 0 60 120" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path d="M 30 10 L 30 106 M 10 78 L 30 106 L 50 78" fill="none" {...arrowCommon} />
        </svg>
      );

    case 'arrow.bidirectional':
      return (
        <svg viewBox="0 0 128 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path
            d="M 14 30 L 114 30 M 36 12 L 14 30 L 36 48 M 92 12 L 114 30 L 92 48"
            fill="none"
            {...arrowCommon}
          />
        </svg>
      );

    case 'arrow.bidirectional_v':
      return (
        <svg viewBox="0 0 60 128" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path
            d="M 30 14 L 30 114 M 12 36 L 30 14 L 48 36 M 12 92 L 30 114 L 48 92"
            fill="none"
            {...arrowCommon}
          />
        </svg>
      );

    case 'arrow.filled_right':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <line x1="10" y1="30" x2="80" y2="30" {...arrowCommon} />
          <polygon points="110,30 78,11 78,49" fill={stroke} {...common} />
        </svg>
      );

    case 'arrow.block_right':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="6,18 76,18 76,6 114,30 76,54 76,42 6,42" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'arrow.block_left':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="114,18 44,18 44,6 6,30 44,54 44,42 114,42" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'arrow.block_up':
      return (
        <svg viewBox="0 0 60 120" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="18,114 18,44 6,44 30,6 54,44 42,44 42,114" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'arrow.block_down':
      return (
        <svg viewBox="0 0 60 120" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="18,6 18,76 6,76 30,114 54,76 42,76 42,6" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'arrow.curved_right':
      return (
        <svg viewBox="0 0 100 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path d="M 12 60 Q 44 12, 86 28" fill="none" {...arrowCommon} />
          <path d="M 67 16 L 87 28 L 71 44" fill="none" {...arrowCommon} />
        </svg>
      );

    case 'arrow.bent_right':
      return (
        <svg viewBox="0 0 100 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path d="M 14 66 L 14 26 L 86 26 M 66 10 L 86 26 L 66 42" fill="none" {...arrowCommon} />
        </svg>
      );

    case 'arrow.uturn':
      return (
        <svg viewBox="0 0 90 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path d="M 16 64 L 54 64 C 76 64, 76 20, 54 20 L 18 20 M 36 6 L 18 20 L 36 34" fill="none" {...arrowCommon} />
        </svg>
      );

    case 'arrow.cycle':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path d="M 18 32 A 24 24 0 0 1 60 22" fill="none" {...arrowCommon} />
          <path d="M 52 12 L 62 23 L 49 28" fill="none" {...arrowCommon} />
          <path d="M 62 48 A 24 24 0 0 1 20 58" fill="none" {...arrowCommon} />
          <path d="M 28 68 L 18 57 L 31 52" fill="none" {...arrowCommon} />
        </svg>
      );

    // =========================================================================
    // Basic Geometry, 3D & Callouts
    // =========================================================================
    case 'basic.square_rect':
      return (
        <svg viewBox="0 0 100 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="2" y="2" width="96" height="56" rx="1" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.rounded_rect':
      return (
        <svg viewBox="0 0 100 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="2" y="2" width="96" height="56" rx="12" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.circle':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <ellipse cx="40" cy="40" rx="36" ry="36" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.ellipse':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <ellipse cx="60" cy="35" rx="57" ry="32" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.triangle':
      return (
        <svg viewBox="0 0 100 90" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="50,4 96,86 4,86" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.pentagon':
      return (
        <svg viewBox="0 0 100 96" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="50,4 96,38 78,92 22,92 4,38" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.hexagon':
      return (
        <svg viewBox="0 0 120 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="24,4 96,4 116,40 96,76 24,76 4,40" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.octagon':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="30,4 70,4 96,30 96,70 70,96 30,96 4,70 4,30" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.star':
      return (
        <svg viewBox="0 0 100 96" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon
            points="50,5 62,36 96,36 68,57 79,90 50,70 21,90 32,57 4,36 38,36"
            fill={effectiveFill}
            {...common}
          />
        </svg>
      );

    case 'basic.cube':
      return (
        <svg viewBox="0 0 100 96" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="50,6 92,24 50,42 8,24" fill={headerFill} {...common} />
          <polygon points="8,24 50,42 50,90 8,72" fill={effectiveFill} {...common} />
          <polygon points="50,42 92,24 92,72 50,90" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.cross':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon
            points="30,6 50,6 50,30 74,30 74,50 50,50 50,74 30,74 30,50 6,50 6,30 30,30"
            fill={effectiveFill}
            {...common}
          />
        </svg>
      );

    case 'basic.parallelogram':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="18,2 118,2 102,58 2,58" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.trapezoid':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="22,4 98,4 116,60 4,60" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.right_triangle':
      return (
        <svg viewBox="0 0 100 90" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="4,4 96,86 4,86" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.chevron':
      return (
        <svg viewBox="0 0 130 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="4,6 102,6 126,32 102,58 4,58 24,32" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.cylinder_h':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path d="M18 4 L104 4 A12 28 0 0 1 104 60 L18 60 A12 28 0 0 1 18 4 Z" fill={effectiveFill} {...common} />
          <ellipse cx="18" cy="32" rx="12" ry="28" fill={headerFill} {...common} />
        </svg>
      );

    case 'basic.callout':
      return (
        <svg viewBox="0 0 140 90" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path
            d="M 10 4 L 130 4 Q 136 4, 136 10 L 136 62 Q 136 68, 130 68 L 46 68 L 24 86 L 28 68 L 10 68 Q 4 68, 4 62 L 4 10 Q 4 4, 10 4 Z"
            fill={effectiveFill}
            {...common}
          />
        </svg>
      );

    case 'basic.cloud':
      return (
        <svg viewBox="0 0 140 90" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path
            d="M 32 76 C 12 76, 4 64, 6 50 C 8 38, 18 30, 30 30 C 34 12, 54 4, 74 10 C 88 14, 96 24, 98 34 C 118 32, 134 44, 134 58 C 134 70, 122 76, 108 76 Z"
            fill={effectiveFill}
            {...common}
          />
        </svg>
      );

    case 'basic.folder':
      return (
        <svg viewBox="0 0 120 84" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path
            d="M 4 10 Q 4 4, 10 4 L 44 4 L 54 16 L 114 16 Q 116 16, 116 20 L 116 74 Q 116 80, 110 80 L 10 80 Q 4 80, 4 74 Z"
            fill={effectiveFill}
            {...common}
          />
          <line x1="4" y1="22" x2="116" y2="22" stroke={stroke} strokeWidth="1.2" opacity="0.4" vectorEffect={ve} />
        </svg>
      );

    case 'basic.bracket_left':
      return (
        <svg viewBox="0 0 40 120" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path
            d="M 32 8 C 20 8, 20 18, 20 34 L 20 48 C 20 56, 14 60, 8 60 C 14 60, 20 64, 20 72 L 20 86 C 20 102, 20 112, 32 112"
            fill="none"
            {...arrowCommon}
          />
        </svg>
      );

    case 'basic.bracket_right':
      return (
        <svg viewBox="0 0 40 120" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path
            d="M 8 8 C 20 8, 20 18, 20 34 L 20 48 C 20 56, 26 60, 32 60 C 26 60, 20 64, 20 72 L 20 86 C 20 102, 20 112, 8 112"
            fill="none"
            {...arrowCommon}
          />
        </svg>
      );

    case 'basic.banner':
      return (
        <svg viewBox="0 0 160 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="4,16 26,16 26,54 4,54 14,35" fill={headerFill} {...common} />
          <polygon points="156,16 134,16 134,54 156,54 146,35" fill={headerFill} {...common} />
          <rect x="20" y="8" width="120" height="42" rx="3" fill={effectiveFill} {...common} />
        </svg>
      );

    // =========================================================================
    // CS, Algorithms, AI & Math
    // =========================================================================
    case 'cs.array':
      return (
        <svg viewBox="0 0 160 50" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="4" width="154" height="42" rx="3" fill={effectiveFill} {...common} />
          <line x1="34" y1="4" x2="34" y2="46" {...common} />
          <line x1="65" y1="4" x2="65" y2="46" {...common} />
          <line x1="96" y1="4" x2="96" y2="46" {...common} />
          <line x1="127" y1="4" x2="127" y2="46" {...common} />
        </svg>
      );

    case 'cs.linked_node':
      return (
        <svg viewBox="0 0 120 52" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="4" width="114" height="44" rx="4" fill={effectiveFill} {...common} />
          <line x1="80" y1="4" x2="80" y2="48" {...common} />
          <circle cx="98" cy="26" r="4.5" fill={stroke} />
        </svg>
      );

    case 'cs.tree_node':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <circle cx="40" cy="40" r="35" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'cs.stack':
      return (
        <svg viewBox="0 0 90 120" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path d="M 10 8 L 10 112 L 80 112 L 80 8" fill="none" {...common} />
          <rect x="14" y="34" width="62" height="22" rx="2" fill={headerFill} {...common} />
          <rect x="14" y="60" width="62" height="22" rx="2" fill={effectiveFill} {...common} />
          <rect x="14" y="86" width="62" height="22" rx="2" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'cs.queue':
      return (
        <svg viewBox="0 0 150 52" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <line x1="10" y1="6" x2="140" y2="6" {...common} />
          <line x1="10" y1="46" x2="140" y2="46" {...common} />
          <rect x="24" y="10" width="24" height="32" rx="2" fill={effectiveFill} {...common} />
          <rect x="54" y="10" width="24" height="32" rx="2" fill={effectiveFill} {...common} />
          <rect x="84" y="10" width="24" height="32" rx="2" fill={headerFill} {...common} />
        </svg>
      );

    case 'cs.hash_table':
      return (
        <svg viewBox="0 0 120 110" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="4" y="4" width="112" height="102" rx="4" fill={effectiveFill} {...common} />
          <line x1="40" y1="4" x2="40" y2="106" {...common} />
          <line x1="4" y1="30" x2="116" y2="30" {...common} />
          <line x1="4" y1="56" x2="116" y2="56" {...common} />
          <line x1="4" y1="82" x2="116" y2="82" {...common} />
        </svg>
      );

    case 'cs.neural_layer':
      return (
        <svg viewBox="0 0 60 130" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="8" y="4" width="44" height="122" rx="22" fill={effectiveFill} {...common} />
          <circle cx="30" cy="28" r="10" fill={headerFill} {...common} />
          <circle cx="30" cy="65" r="10" fill={headerFill} {...common} />
          <circle cx="30" cy="102" r="10" fill={headerFill} {...common} />
        </svg>
      );

    case 'cs.matrix':
      return (
        <svg viewBox="0 0 120 100" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path d="M 16 6 L 6 6 L 6 94 L 16 94" fill="none" {...arrowCommon} />
          <path d="M 104 6 L 114 6 L 114 94 L 104 94" fill="none" {...arrowCommon} />
          <rect x="20" y="14" width="80" height="72" rx="2" fill={effectiveFill} {...common} />
          <line x1="47" y1="14" x2="47" y2="86" {...common} />
          <line x1="73" y1="14" x2="73" y2="86" {...common} />
          <line x1="20" y1="38" x2="100" y2="38" {...common} />
          <line x1="20" y1="62" x2="100" y2="62" {...common} />
        </svg>
      );

    default:
      return null;
  }
}
