/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import {
  CORE_CATEGORIES,
  CORE_SHAPE_MAP,
  CORE_SHAPES,
  legacyShapeToCoreId,
} from './coreShapes';
import { getShapeDefinition, searchAllShapes } from './shapeRegistry';

describe('coreShapes & shapeRegistry', () => {
  it('defines all 8 core categories with unique IDs, valid ports, and rich database variants', () => {
    expect(CORE_CATEGORIES).toHaveLength(8);
    expect(CORE_SHAPES.length).toBeGreaterThanOrEqual(85);
    expect(CORE_SHAPE_MAP.size).toBe(CORE_SHAPES.length);

    // Ensure every Database / Storage / ERD variation is preserved distinctly
    const dbIds = [
      'db.cylinder',
      'db.lined_cylinder',
      'db.horizontal_cylinder',
      'db.datastore',
      'db.bucket',
      'db.document_db',
      'db.key_value',
      'db.graph_db',
      'db.columnar_db',
      'db.data_warehouse',
      'db.queue',
      'erd.entity',
      'erd.weak_entity',
      'erd.attribute',
      'erd.relationship',
    ];
    for (const id of dbIds) {
      expect(getShapeDefinition(id)).toBeDefined();
    }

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

  it('maps legacy shapes cleanly and ranks search hits across database variations', () => {
    expect(legacyShapeToCoreId('database')).toBe('db.cylinder');
    expect(legacyShapeToCoreId('decision')).toBe('flowchart.decision');
    expect(legacyShapeToCoreId('terminal')).toBe('flowchart.terminal');
    expect(legacyShapeToCoreId('class')).toBe('uml.class');
    expect(legacyShapeToCoreId('note')).toBe('basic.sticky_note');
    expect(legacyShapeToCoreId('process')).toBe('flowchart.process');

    const dbHits = searchAllShapes('database');
    expect(dbHits.length).toBeGreaterThanOrEqual(10);
    expect(dbHits[0]?.packId).toBe('core');
    expect(dbHits.some((h) => h.id === 'db.graph_db')).toBe(true);
    expect(dbHits.some((h) => h.id === 'db.document_db')).toBe(true);
  });
});
