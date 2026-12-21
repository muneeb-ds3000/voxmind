import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';

import { readCustomShapes, saveCustomShape } from './customShapesStore';
import { parseVoxDiagramFile } from './diagramFileFormat';
import { sanitizeSvgMarkup } from './svgSanitize';

describe('sanitizeSvgMarkup', () => {
  it('strips scripts, event handlers, foreignObject, and javascript URLs', () => {
    const dirty = [
      '<script>window.__pwned = true;</script>',
      '<img src="x" onerror="alert(1)" />',
      '<foreignObject><div onclick="alert(2)">nope</div></foreignObject>',
      '<path d="M 0 0 L 20 20" stroke="#2563eb" onmouseover="alert(3)" />',
      '<rect x="2" y="3" width="40" height="20" fill="url(#g1)" style="background:url(javascript:alert(4))" />',
      '<a href="javascript:alert(5)"><circle cx="10" cy="10" r="5" /></a>',
    ].join('');

    const clean = sanitizeSvgMarkup(dirty);
    const lower = clean.toLowerCase();

    expect(lower).not.toContain('<script');
    expect(lower).not.toContain('onerror');
    expect(lower).not.toContain('onclick');
    expect(lower).not.toContain('onmouseover');
    expect(lower).not.toContain('foreignobject');
    expect(lower).not.toContain('javascript:');
    expect(clean).toContain('<path');
    expect(clean).toContain('M 0 0 L 20 20');
    expect(clean).toContain('url(#g1)');
    expect(clean).not.toContain('<a');
  });

  it('preserves legitimate freehand paths, gradients, and labels', () => {
    const valid =
      '<defs><linearGradient id="g1"><stop offset="0%" stop-color="#3b82f6" /></linearGradient></defs>' +
      '<path d="M 1 2 C 3 4 5 6 7 8" fill="none" stroke="url(#g1)" stroke-width="2" />' +
      '<text x="10" y="20">Hello</text>';

    const clean = sanitizeSvgMarkup(valid);
    expect(clean).toContain('linearGradient');
    expect(clean).toContain('M 1 2 C 3 4 5 6 7 8');
    expect(clean).toContain('Hello');
  });

  it('sanitizes custom_svg inside imported .voxdiagram files', () => {
    const payload = JSON.stringify({
      format: 'voxmind-diagram',
      version: 1,
      title: 'Untrusted Import',
      diagram_type: 'flowchart',
      state: {
        active_engine: 'flow',
        diagram_type: 'flowchart',
        title: 'Untrusted Import',
        flow: {
          nodes: [
            {
              id: 'n1',
              label: 'Node',
              shape: 'process',
              custom_svg: '<script>evil()</script><path d="M0 0 L10 10" onload="bad()" />',
            },
          ],
          edges: [],
          direction: 'TB',
        },
        whiteboard: { elements: [], app_state: {} },
      },
    });

    const parsed = parseVoxDiagramFile(payload, 'test.voxdiagram');
    const svg = String(parsed.state.flow.nodes[0]?.custom_svg ?? '');
    expect(svg.toLowerCase()).not.toContain('script');
    expect(svg.toLowerCase()).not.toContain('onload');
    expect(svg).toContain('M0 0 L10 10');
  });

  it('sanitizes custom shapes both on save and when read from poisoned localStorage', () => {
    const domWin = new Window({ url: 'http://127.0.0.1:3000/app/diagrams' });
    const prevWin = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = domWin;
    try {
      window.localStorage.clear();
      const saved = saveCustomShape({
        name: 'Poison Sketch',
        svgBody: '<script>evil()</script><path d="M 1 1 L 9 9" onerror="pwn()" />',
        viewBox: '0 0 20 20',
      });
      expect(saved.svgBody.toLowerCase()).not.toContain('script');
      expect(saved.svgBody.toLowerCase()).not.toContain('onerror');
      expect(saved.svgBody).toContain('M 1 1 L 9 9');

      // Also verify direct localStorage tampering is stripped on readCustomShapes().
      window.localStorage.setItem(
        'voxmind.diagram.customShapes.v1',
        JSON.stringify([
          {
            id: 'custom.tampered',
            name: 'Tampered',
            svgBody: '<foreignObject><img src=x onerror=alert(1)></foreignObject><circle cx="5" cy="5" r="4"/>',
            viewBox: '0 0 20 20',
            defaultWidth: 100,
            defaultHeight: 100,
            createdAt: '2026-12-21T00:00:00Z',
          },
        ]),
      );
      const shapes = readCustomShapes();
      const tampered = shapes.find((s) => s.id === 'custom.tampered');
      expect(tampered).toBeDefined();
      expect(tampered!.svgBody.toLowerCase()).not.toContain('foreignobject');
      expect(tampered!.svgBody.toLowerCase()).not.toContain('onerror');
      expect(tampered!.svgBody).toContain('<circle');
    } finally {
      (globalThis as Record<string, unknown>).window = prevWin;
      domWin.close();
    }
  });
});
