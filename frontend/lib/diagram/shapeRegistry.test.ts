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
  it('defines all 13 authoritative diagram shape categories with valid ports and aliases', () => {
    expect(CORE_CATEGORIES).toEqual([
      'Basic Shapes, Arrows & Callouts',
      'Flowchart (ISO 5807)',
      'ERD / Database Schema',
      'BPMN 2.0',
      'C4 Model',
      'Data Flow Diagrams (DFD)',
      'UML 2.5 — Structural',
      'UML 2.5 — Behavioral',
      'CS, Algorithms, AI & Math',
      'Network, Cloud & Infrastructure',
      'UI Wireframes & Mockups',
      'Enterprise & Systems (ArchiMate, SysML, EIP)',
      'Engineering, Circuits & P&ID',
    ]);
    expect(CORE_SHAPES.length).toBeGreaterThanOrEqual(200);
    expect(CORE_SHAPE_MAP.size).toBe(CORE_SHAPES.length);

    // Key authoritative domain shapes across all categories
    const requiredIds = [
      'arrow.right',
      'arrow.left',
      'arrow.up',
      'arrow.down',
      'arrow.bidirectional',
      'arrow.filled_right',
      'arrow.block_right',
      'arrow.curved_right',
      'arrow.bent_right',
      'arrow.uturn',
      'arrow.cycle',
      'basic.star',
      'basic.cube',
      'basic.cloud',
      'basic.callout',
      'basic.folder',
      'cs.array',
      'cs.linked_node',
      'cs.stack',
      'flowchart.process',
      'flowchart.loop_start',
      'flowchart.internal_storage',
      'erd.table',
      'erd.weak_entity',
      'erd.identifying_relationship',
      'bpmn.task_user',
      'bpmn.gateway_event',
      'c4.person',
      'c4.system_boundary',
      'dfd.process_gs',
      'dfd.datastore_gs',
      'uml.template_class',
      'uml.active_class',
      'uml.module',
      'uml.provided_interface',
      'uml.provided_required_interface',
      'uml.boundary_lifeline',
      'uml.control_lifeline',
      'uml.entity_lifeline',
      'uml.database_lifeline',
      'uml.boundary_object',
      'uml.control_object',
      'uml.entity_object',
      'uml.combined_fragment',
      'uml.timing_waveform',
      'uml.object',
      'flowchart.collate',
      'basic.parallelogram',
      'basic.trapezoid',
      'net.router',
      'net.k8s_pod',
      'ui.browser',
      'ui.search_bar',
      'archi.app_component',
      'sysml.requirement',
      'eip.router',
    ];
    for (const id of requiredIds) {
      expect(getShapeDefinition(id)).toBeDefined();
    }

    expect(getShapeDefinition('basic.parallelogram')?.id).toBe('basic.parallelogram');
    expect(getShapeDefinition('flowchart.collate')?.id).toBe('flowchart.collate');

    // Backward-compatible retired alias resolution
    expect(resolveShapeId('basic.rect')).toBe('flowchart.process');
    expect(resolveShapeId('db.graph_db')).toBe('drawio.office_databases.database_cube');
    expect(resolveShapeId('cs.folder')).toBe('drawio.aws4.folder');
    expect(resolveShapeId('arch.system')).toBe('c4.system');

    for (const s of CORE_SHAPES) {
      expect(s.defaultWidth).toBeGreaterThan(15);
      expect(s.defaultHeight).toBeGreaterThan(15);
      expect(s.ports.length).toBeGreaterThanOrEqual(2);
      for (const p of s.ports) {
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(1);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(1);
      }
    }
  });

  it('maps legacy shapes, supports per-group subcategory filters, and scopes kind search', () => {
    expect(legacyShapeToCoreId('database')).toBe('db.cylinder');
    expect(legacyShapeToCoreId('decision')).toBe('flowchart.decision');
    expect(legacyShapeToCoreId('terminal')).toBe('flowchart.terminator');
    expect(legacyShapeToCoreId('class')).toBe('uml.class');
    expect(legacyShapeToCoreId('note')).toBe('uml.note');
    expect(legacyShapeToCoreId('process')).toBe('flowchart.process');

    const arrowHits = searchAllShapes('right arrow', { kind: 'shape' });
    expect(arrowHits.some((h) => h.id === 'arrow.right')).toBe(true);
    expect(arrowHits.every((h) => h.kind === 'shape')).toBe(true);

    const bpmnHits = searchAllShapes('gateway', { kind: 'shape' });
    expect(bpmnHits.length).toBeGreaterThanOrEqual(5);
    expect(bpmnHits.every((h) => h.kind === 'shape')).toBe(true);

    const erdTables = filterShapesLocally(CORE_SHAPES, '', 'ER Tables');
    expect(erdTables).toHaveLength(1);
    expect(erdTables[0]?.id).toBe('erd.table');

    const classDiagramShapes = filterShapesLocally(CORE_SHAPES, 'template', '1. Class Diagram');
    expect(classDiagramShapes).toHaveLength(1);
    expect(classDiagramShapes[0]?.id).toBe('uml.template_class');
  });
});
