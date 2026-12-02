/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import {
  computeAutoInsideFontSize,
  defaultInitialLabelForShape,
} from './shapeDefaults';
import { getShapeDefinition } from './shapeRegistry';

describe('shapeDefaults', () => {
  it('leaves geometric shapes and arrows blank on drop while keeping card titles and icon captions', () => {
    const blockUp = getShapeDefinition('arrow.block_up')!;
    const star = getShapeDefinition('basic.star')!;
    const rect = getShapeDefinition('basic.square_rect')!;
    const arrowRight = getShapeDefinition('arrow.right')!;
    const erTable = getShapeDefinition('erd.table')!;
    const umlClass = getShapeDefinition('uml.class')!;
    const c4Person = getShapeDefinition('c4.person')!;

    expect(defaultInitialLabelForShape(blockUp)).toBe('');
    expect(defaultInitialLabelForShape(star)).toBe('');
    expect(defaultInitialLabelForShape(rect)).toBe('');
    expect(defaultInitialLabelForShape(arrowRight)).toBe('');

    expect(defaultInitialLabelForShape(erTable)).toBe('Table / Entity Box');
    expect(defaultInitialLabelForShape(umlClass)).toBe('Class Box');
    expect(defaultInitialLabelForShape(c4Person)).toBe('Person');
  });

  it('scales built-in inside font size down cleanly for narrow interiors', () => {
    const normal = computeAutoInsideFontSize('API', 180, 90, 'basic.square_rect');
    const tight = computeAutoInsideFontSize(
      'Long Label Inside Narrow Arrow',
      68,
      136,
      'arrow.block_up',
    );
    expect(normal).toBeGreaterThanOrEqual(11);
    expect(tight).toBeLessThanOrEqual(normal);
    expect(tight).toBeGreaterThanOrEqual(9);
  });
});
