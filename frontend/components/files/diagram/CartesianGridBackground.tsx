'use client';

import { Background, BackgroundVariant, useViewport } from '@xyflow/react';

import { computeNestedGridLayers } from '@/lib/diagram/cartesianGrid';

interface CartesianGridBackgroundProps {
  isDark: boolean;
}

/**
 * 3-layer nested Cartesian coordinate grid where each square physically expands
 * on zoom and recursively subdivides 5x5 inside itself across 5%–16,000% zoom.
 */
export function CartesianGridBackground({ isDark }: CartesianGridBackgroundProps) {
  const { zoom } = useViewport();
  const layers = computeNestedGridLayers(zoom);
  const maxAlpha = isDark ? 0.25 : 0.30;
  const rgb = isDark ? '148, 163, 184' : '100, 116, 139';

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
            color={`rgba(${rgb}, ${(layer.opacity * maxAlpha).toFixed(3)})`}
          />
        ) : null,
      )}
    </>
  );
}
