'use client';

import { Background, BackgroundVariant, useViewport } from '@xyflow/react';

import { computeAdaptiveGridStep } from '@/lib/diagram/cartesianGrid';

interface CartesianGridBackgroundProps {
  isDark: boolean;
}

/**
 * Dual-tier Cartesian coordinate grid background (minor + major axis subdivisions)
 * that scales seamlessly from 5% overview out to 16,000% zoom.
 */
export function CartesianGridBackground({ isDark }: CartesianGridBackgroundProps) {
  const { zoom } = useViewport();
  const { minorGap, majorGap } = computeAdaptiveGridStep(zoom);

  return (
    <>
      <Background
        id="vm-grid-minor"
        variant={BackgroundVariant.Lines}
        gap={minorGap}
        lineWidth={1}
        color={isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(100, 116, 139, 0.12)'}
      />
      <Background
        id="vm-grid-major"
        variant={BackgroundVariant.Lines}
        gap={majorGap}
        lineWidth={1.2}
        color={isDark ? 'rgba(148, 163, 184, 0.19)' : 'rgba(100, 116, 139, 0.26)'}
      />
    </>
  );
}
