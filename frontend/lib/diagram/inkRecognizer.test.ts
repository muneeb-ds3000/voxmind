import { describe, expect, it } from 'vitest';

import { type InkStroke, recognizeInkSketch } from './inkRecognizer';

describe('inkRecognizer', () => {
  it('recognizes a 2-stroke hand-drawn database cylinder and emits crisp cylinder SVG', () => {
    const topOval: InkStroke = [];
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      topOval.push({
        x: 200 + Math.cos(a) * 60,
        y: 80 + Math.sin(a) * 18,
      });
    }
    const bodyU: InkStroke = [
      { x: 140, y: 84 },
      { x: 140, y: 170 },
      { x: 145, y: 192 },
      { x: 200, y: 202 },
      { x: 255, y: 192 },
      { x: 260, y: 170 },
      { x: 260, y: 84 },
    ];

    const res = recognizeInkSketch([topOval, bodyU]);
    expect(res.matches.length).toBeGreaterThan(0);
    expect(res.matches[0]?.shapeId).toBe('db.cylinder');
    expect(res.beautified.svgBody).toContain('<ellipse');
    expect(res.beautified.svgBody).toContain('<path');
    expect(res.beautified.primitiveSummary).toContain('Cylinder');
  });

  it('recognizes a hand-drawn rectangle and class box with horizontal divider', () => {
    const rectStroke: InkStroke = [
      { x: 50, y: 50 },
      { x: 250, y: 52 },
      { x: 248, y: 180 },
      { x: 48, y: 178 },
      { x: 50, y: 50 },
    ];
    const rectRes = recognizeInkSketch([rectStroke]);
    expect(rectRes.matches[0]?.shapeId).toBe('flowchart.process');
    expect(rectRes.beautified.svgBody).toContain('<rect');

    const divider1: InkStroke = [
      { x: 55, y: 95 },
      { x: 245, y: 96 },
    ];
    const classRes = recognizeInkSketch([rectStroke, divider1]);
    expect(['uml.class', 'erd.table']).toContain(classRes.matches[0]?.shapeId);
  });

  it('recognizes a diamond and concentric double circle', () => {
    const diamond: InkStroke = [
      { x: 150, y: 30 },
      { x: 240, y: 110 },
      { x: 150, y: 190 },
      { x: 60, y: 110 },
      { x: 150, y: 30 },
    ];
    const diamondRes = recognizeInkSketch([diamond]);
    expect(diamondRes.matches[0]?.shapeId).toBe('flowchart.decision');
    expect(diamondRes.beautified.svgBody).toContain('<polygon');

    const mkCircle = (r: number): InkStroke => {
      const pts: InkStroke = [];
      for (let i = 0; i <= 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        pts.push({ x: 160 + Math.cos(a) * r, y: 140 + Math.sin(a) * r });
      }
      return pts;
    };
    const circleRes = recognizeInkSketch([mkCircle(55)]);
    expect(circleRes.matches[0]?.shapeId).toBe('bpmn.start');

    const doubleRes = recognizeInkSketch([mkCircle(58), mkCircle(38)]);
    expect(doubleRes.matches[0]?.shapeId).toBe('bpmn.intermediate');
  });

  it('handles empty input safely', () => {
    const res = recognizeInkSketch([]);
    expect(res.matches).toEqual([]);
    expect(res.beautified.svgBody).toBe('');
  });
});
