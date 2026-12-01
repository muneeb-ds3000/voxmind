'use client';

/**
 * Crisp parametric SVG primitives for the 16 built-in core diagram shapes.
 * Supports stroke width/dash patterns, gradients, rounded corners, and clean
 * non-scaling strokes on stretchable nodes.
 */

interface ParametricShapeSvgProps {
  shapeId: string;
  fill: string;
  stroke: string;
  headerFill: string;
  strokeWidth?: number;
  strokeDasharray?: string;
  gradientId?: string;
  gradientColor?: string;
  gradientDirection?: 'south' | 'north' | 'east' | 'west';
  rounded?: boolean;
  className?: string;
}

function gradientCoords(dir?: 'south' | 'north' | 'east' | 'west') {
  switch (dir) {
    case 'north':
      return { x1: '0%', y1: '100%', x2: '0%', y2: '0%' };
    case 'east':
      return { x1: '0%', y1: '0%', x2: '100%', y2: '0%' };
    case 'west':
      return { x1: '100%', y1: '0%', x2: '0%', y2: '0%' };
    case 'south':
    default:
      return { x1: '0%', y1: '0%', x2: '0%', y2: '100%' };
  }
}

export function ParametricShapeSvg({
  shapeId,
  fill,
  stroke,
  headerFill,
  strokeWidth = 2,
  strokeDasharray,
  gradientId,
  gradientColor,
  gradientDirection = 'south',
  rounded,
  className = 'h-full w-full',
}: ParametricShapeSvgProps) {
  const ve = 'non-scaling-stroke' as const;
  const hasGradient = Boolean(gradientId && gradientColor && fill !== 'none');
  const effectiveFill = hasGradient ? `url(#${gradientId})` : fill;

  const common = {
    stroke,
    strokeWidth,
    strokeDasharray,
    vectorEffect: ve,
    strokeLinejoin: 'round' as const,
    strokeLinecap: 'round' as const,
  };

  const renderGradientDef = () => {
    if (!hasGradient) return null;
    const coords = gradientCoords(gradientDirection);
    return (
      <defs>
        <linearGradient id={gradientId} {...coords}>
          <stop offset="0%" stopColor={fill} />
          <stop offset="100%" stopColor={gradientColor} />
        </linearGradient>
      </defs>
    );
  };

  switch (shapeId) {
    case 'db.cylinder':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <path
            d="M4 16 C4 7, 96 7, 96 16 L96 84 C96 93, 4 93, 4 84 Z"
            fill={effectiveFill}
            {...common}
          />
          <ellipse cx="50" cy="16" rx="46" ry="9" fill={headerFill} {...common} />
        </svg>
      );

    case 'basic.rect':
      return (
        <svg viewBox="0 0 100 60" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <rect x="2" y="2" width="96" height="56" rx={rounded ? 10 : 2} fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.rounded':
      return (
        <svg viewBox="0 0 100 60" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <rect
            x="2"
            y="2"
            width="96"
            height="56"
            rx={rounded === false ? 2 : 12}
            ry={rounded === false ? 2 : 12}
            fill={effectiveFill}
            {...common}
          />
        </svg>
      );

    case 'basic.pill':
      return (
        <svg viewBox="0 0 120 50" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <rect x="2" y="2" width="116" height="46" rx="23" ry="23" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.circle':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <ellipse cx="50" cy="50" rx="46" ry="46" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.diamond':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <polygon points="50,3 97,50 50,97 3,50" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.hexagon':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <polygon points="18,3 102,3 118,35 102,67 18,67 2,35" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.parallelogram':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <polygon points="18,3 117,3 102,57 3,57" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.triangle':
      return (
        <svg viewBox="0 0 100 90" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <polygon points="50,4 96,86 4,86" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'basic.cloud':
      return (
        <svg viewBox="0 0 140 86" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <path
            d="M32 76 L108 76 C126 76 135 64 135 50 C135 37 125 27 112 26 C108 11 94 3 78 3 C62 3 49 12 45 25 C40 23 34 22 28 24 C15 28 6 39 6 52 C6 66 17 76 32 76 Z"
            fill={effectiveFill}
            {...common}
          />
        </svg>
      );

    case 'basic.sticky_note':
      return (
        <svg viewBox="0 0 100 80" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <polygon points="2,2 82,2 98,18 98,78 2,78" fill={effectiveFill} {...common} />
          <polyline points="82,2 82,18 98,18" fill={headerFill} {...common} />
        </svg>
      );

    case 'uml.class':
    case 'uml.interface':
    case 'uml.abstract':
    case 'uml.enum':
    case 'erd.entity':
      return (
        <svg viewBox="0 0 120 90" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <rect x="2" y="2" width="116" height="86" rx="5" fill={effectiveFill} {...common} />
          <rect x="2" y="2" width="116" height="24" rx="5" fill={headerFill} {...common} />
          <line x1="2" y1="56" x2="118" y2="56" stroke={stroke} strokeWidth="1.2" opacity="0.45" vectorEffect={ve} />
        </svg>
      );

    default:
      return (
        <svg viewBox="0 0 100 60" preserveAspectRatio="none" className={className} aria-hidden="true">
          {renderGradientDef()}
          <rect x="2" y="2" width="96" height="56" rx="10" fill={effectiveFill} {...common} />
        </svg>
      );
  }
}
