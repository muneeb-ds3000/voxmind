import { describe, expect, it } from 'vitest';

import type { DiagramStudioState } from '@/lib/api/endpoints';
import {
  diagramFileSlug,
  parseVoxDiagramFile,
  serializeVoxDiagramFile,
} from './diagramFileFormat';

const SAMPLE_STATE: DiagramStudioState = {
  active_engine: 'flow',
  diagram_type: 'flowchart',
  title: 'Auth Flow',
  flow: {
    direction: 'LR',
    nodes: [
      {
        id: 'n1',
        label: 'Start',
        shape: 'terminal',
        shape_id: 'flowchart.terminator',
        color: 'blue',
        position: { x: 40, y: 80 },
      },
    ],
    edges: [],
  },
  whiteboard: { elements: [], app_state: {} },
  ai_generated: false,
};

describe('diagramFileFormat', () => {
  it('round-trips V1 .voxdiagram envelope cleanly', () => {
    const json = serializeVoxDiagramFile('Auth Flow v2', 'flowchart', SAMPLE_STATE);
    const parsed = parseVoxDiagramFile(json, 'fallback.voxdiagram');
    expect(parsed.title).toBe('Auth Flow v2');
    expect(parsed.diagram_type).toBe('flowchart');
    expect(parsed.state.flow.direction).toBe('LR');
    expect(parsed.state.flow.nodes).toHaveLength(1);
    expect(parsed.state.flow.nodes[0]?.label).toBe('Start');
    expect(diagramFileSlug('Auth Flow v2!')).toBe('auth-flow-v2');
  });

  it('supports raw DiagramStudioState JSON and rejects corrupt input', () => {
    const raw = JSON.stringify(SAMPLE_STATE);
    const parsed = parseVoxDiagramFile(raw, 'raw-diagram.voxdiagram');
    expect(parsed.title).toBe('Auth Flow');
    expect(parsed.state.flow.nodes).toHaveLength(1);

    expect(() => parseVoxDiagramFile('')).toThrow();
    expect(() => parseVoxDiagramFile('not json')).toThrow();
    expect(() => parseVoxDiagramFile('{"hello":"world"}')).toThrow();
  });

  it('preserves flow.background settings across clear/transparent and solid-color saves', () => {
    const clearState: DiagramStudioState = {
      ...SAMPLE_STATE,
      flow: {
        ...SAMPLE_STATE.flow,
        background: { enabled: false, mode: 'grid' },
      },
    };
    const clearParsed = parseVoxDiagramFile(
      serializeVoxDiagramFile('Clear Bg', 'flowchart', clearState),
      'clear.voxdiagram',
    );
    expect(clearParsed.state.flow.background).toEqual({ enabled: false, mode: 'grid' });

    const solidState: DiagramStudioState = {
      ...SAMPLE_STATE,
      flow: {
        ...SAMPLE_STATE.flow,
        background: { enabled: true, mode: 'solid', color: '#ffffff' },
      },
    };
    const solidParsed = parseVoxDiagramFile(
      serializeVoxDiagramFile('White Solid Bg', 'flowchart', solidState),
      'solid.voxdiagram',
    );
    expect(solidParsed.state.flow.background).toEqual({
      enabled: true,
      mode: 'solid',
      color: '#ffffff',
    });
  });
});
