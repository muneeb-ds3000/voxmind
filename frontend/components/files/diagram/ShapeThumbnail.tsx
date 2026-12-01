'use client';

import type { CSSProperties } from 'react';

import { ParametricShapeSvg } from '@/components/files/diagram/ParametricShapeSvg';
import type { DiagramShapeDefinition } from '@/lib/diagram/types';

interface ShapeThumbnailProps {
  shape: Pick<
    DiagramShapeDefinition,
    'id' | 'renderKind' | 'viewBox' | 'svgBody' | 'colorMode'
  >;
  className?: string;
}

const THUMB_THEME_VARS: CSSProperties = {
  '--vm-node-fill': 'var(--card)',
  '--vm-node-stroke': 'currentColor',
} as CSSProperties;

export function ShapeThumbnail({
  shape,
  className = 'size-8',
}: ShapeThumbnailProps) {
  if (shape.renderKind === 'parametric') {
    return (
      <div className={className}>
        <ParametricShapeSvg
          shapeId={shape.id}
          fill="var(--card)"
          stroke="currentColor"
          headerFill="var(--blue-wash)"
        />
      </div>
    );
  }

  return (
    <div
      className={
        shape.colorMode === 'brand-fixed'
          ? `${className} flex items-center justify-center rounded bg-white/95 p-0.5`
          : `${className} flex items-center justify-center`
      }
      style={THUMB_THEME_VARS}
    >
      <svg
        viewBox={shape.viewBox || '0 0 100 100'}
        className="h-full w-full overflow-visible"
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: shape.svgBody || '' }}
      />
    </div>
  );
}
