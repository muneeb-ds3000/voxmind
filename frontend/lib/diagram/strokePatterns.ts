import type { DiagramStrokePattern } from '@/lib/api/endpoints';

export interface StrokePatternOption {
  value: DiagramStrokePattern;
  label: string;
  dashArray?: string;
}

/** Draw.io-matched 8 stroke dash / dot patterns (solid -> dashed -> dash-dot -> dotted). */
export const STROKE_PATTERN_OPTIONS: readonly StrokePatternOption[] = [
  { value: 'solid', label: 'Solid', dashArray: undefined },
  { value: 'dashed', label: 'Dashed (Tight)', dashArray: '6 4' },
  { value: 'dashed_wide', label: 'Dashed (Medium)', dashArray: '6 8' },
  { value: 'long_dash', label: 'Long Dash', dashArray: '14 8' },
  { value: 'dash_dot', label: 'Dash-Dot', dashArray: '10 4 2 4' },
  { value: 'dotted_dense', label: 'Dotted (Fine)', dashArray: '1.5 2.5' },
  { value: 'dotted', label: 'Dotted (Standard)', dashArray: '2.5 5' },
  { value: 'dotted_wide', label: 'Dotted (Wide)', dashArray: '2.5 9' },
] as const;

export function strokeDashArrayFor(pattern?: DiagramStrokePattern): string | undefined {
  const found = STROKE_PATTERN_OPTIONS.find((opt) => opt.value === pattern);
  return found?.dashArray;
}

export function cssBorderStyleFor(
  pattern?: DiagramStrokePattern,
): 'solid' | 'dashed' | 'dotted' {
  if (!pattern || pattern === 'solid') return 'solid';
  if (pattern.startsWith('dotted')) return 'dotted';
  return 'dashed';
}
