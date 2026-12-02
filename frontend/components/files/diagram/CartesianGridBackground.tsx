'use client';

import { Background, BackgroundVariant, useViewport } from '@xyflow/react';

import { computeFixedGridLayers } from '@/lib/diagram/cartesianGrid';

interface CartesianGridBackgroundProps {
  isDark: boolean;
}

/**
 * Fixed Draw.io 4x4 Cartesian coordinate grid (`10` minor / `40` major) where
 * boxes scale linearly with zoom without ever resetting or subdividing.
 */
export function CartesianGridBackground({ isDark }: CartesianGridBackgroundProps) {
  const { zoom } = useViewport();
  const layers = computeFixedGridLayers(zoom);
  const rgb = isDark ? '148, 163, 184' : '100, 116, 139';
  const alphaScale: Record<'minor' | 'major', number> = {
    minor: isDark ? 0.085 : 0.115,
    major: isDark ? 0.21 : 0.26,
  };

  return (
    <>
      {layers.map((layer) =>
        layer.opacity > 0.01 ? (
          <Background
            key={layer.id}
            id={`vm-grid-${layer.id}`}
            variant={BackgroundVariant.Lines}
            gap={layer.gap}
            lineWidth={layer.lineWidth}
            color={`rgba(${rgb}, ${(layer.opacity * alphaScale[layer.id]).toFixed(3)})`}
          />
        ) : null,
      )}
    </>
  );
}
