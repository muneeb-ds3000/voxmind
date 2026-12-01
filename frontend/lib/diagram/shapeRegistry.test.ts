/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import {
  CORE_CATEGORIES,
  CORE_SHAPE_MAP,
  CORE_SHAPES,
  legacyShapeToCoreId,
} from './coreShapes';
import {
  filterShapesLocally,
  getShapeDefinition,
  resolveShapeId,
  searchAllShapes,
} from './shapeRegistry';

describe('coreShapes & shapeRegistry', () => {
  it('defines lean built-in core categories with valid ports and retired shape aliases', () => {
    expect(CORE_CATEGORIES).toEqual(['General', 'UML & ER Cards']);
    expect(CORE_SHAPES).toHaveLength(16);
    expect(CORE_SHAPE_MAP.size).toBe(CORE_SHAPES.length);

    expect(resolveShapeId('db.graph_db')).toBe('drawio.office_databases.database_cube');
    expect(resolveShapeId('flowchart.decision')).toBe('drawio.flowchart.decision');
    expect(resolveShapeId('cs.folder')).toBe('drawio.aws4.folder');
    expect(resolveShapeId('uml.component')).toBe('excali.uml_component_diagram.component');

    expect(getShapeDefinition('db.cylinder')).toBeDefined();
    expect(getShapeDefinition('uml.class')).toBeDefined();
    expect(getShapeDefinition('erd.entity')).toBeDefined();

    for (const s of CORE_SHAPES) {
      expect(s.defaultWidth).toBeGreaterThan(20);
      expect(s.defaultHeight).toBeGreaterThan(20);
      expect(s.ports.length).toBeGreaterThanOrEqual(2);
      for (const p of s.ports) {
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(1);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(1);
      }
    }
  });

  it('maps legacy shapes, supports per-group filtering, and ranks search hits', () => {
    expect(legacyShapeToCoreId('database')).toBe('db.cylinder');
    expect(legacyShapeToCoreId('decision')).toBe('basic.diamond');
    expect(legacyShapeToCoreId('terminal')).toBe('basic.pill');
    expect(legacyShapeToCoreId('class')).toBe('uml.class');
    expect(legacyShapeToCoreId('note')).toBe('basic.sticky_note');
    expect(legacyShapeToCoreId('process')).toBe('basic.rounded');

    const diamondHits = searchAllShapes('diamond');
    expect(diamondHits.length).toBeGreaterThanOrEqual(1);
    expect(diamondHits[0]?.id).toBe('basic.diamond');

    const localFiltered = filterShapesLocally(CORE_SHAPES, 'cylinder', 'Primitives');
    expect(localFiltered).toHaveLength(1);
    expect(localFiltered[0]?.id).toBe('db.cylinder');

    const umlFiltered = filterShapesLocally(CORE_SHAPES, '', 'Structural Cards');
    expect(umlFiltered).toHaveLength(5);
  });
});
