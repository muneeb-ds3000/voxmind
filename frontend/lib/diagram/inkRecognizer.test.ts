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
    expect(['flowchart.process', 'basic.square_rect']).toContain(rectRes.matches[0]?.shapeId);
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
    expect(['bpmn.start', 'basic.circle']).toContain(circleRes.matches[0]?.shapeId);

    const doubleRes = recognizeInkSketch([mkCircle(58), mkCircle(38)]);
    expect(doubleRes.matches[0]?.shapeId).toBe('bpmn.intermediate');
  });

  it('recognizes wide multi-point detached right arrow without misclassifying chevron as 4-gon', () => {
    // Reproduces user screenshot: long slightly wavy shaft + detached multi-point '>' chevron
    const shaft: InkStroke = [];
    for (let i = 0; i <= 14; i++) {
      shaft.push({ x: 60 + i * 24, y: 150 + Math.sin(i * 0.5) * 2 });
    }
    const chevron: InkStroke = [];
    for (let i = 0; i <= 8; i++) {
      chevron.push({ x: 375 + i * 5, y: 118 + i * 4 });
    }
    for (let i = 1; i <= 8; i++) {
      chevron.push({ x: 415 - i * 5, y: 150 + i * 4 });
    }

    const res = recognizeInkSketch([shaft, chevron]);
    expect(res.beautified.primitiveSummary).toBe('Right Arrow');
    expect(res.beautified.primitiveSummary).not.toContain('4-gon');
    expect(res.matches[0]?.shapeId).toBe('arrow.right');
    expect(res.matches[0]?.confidence).toBeGreaterThanOrEqual(0.85);
    expect(res.syntheticVariants.length).toBeGreaterThanOrEqual(2);

    // Shaft tip joins directly into chevron apex inside <path d="M sx sy L tipX tipY M ... L tipX tipY L ...">
    const m = res.beautified.svgBody.match(
      /L\s+([\d.]+)\s+([\d.]+)\s+M\s+[\d.]+\s+[\d.]+\s+L\s+([\d.]+)\s+([\d.]+)/,
    );
    expect(m).not.toBeNull();
    expect(m?.[1]).toBe(m?.[3]);
    expect(m?.[2]).toBe(m?.[4]);
  });

  it('recognizes directional arrows (1-stroke, left, up, down, bidirectional) and $P geometric shapes', () => {
    const oneStrokeRight: InkStroke = [
      { x: 60, y: 140 },
      { x: 260, y: 140 },
      { x: 220, y: 105 },
    ];
    expect(recognizeInkSketch([oneStrokeRight]).matches[0]?.shapeId).toBe('arrow.right');

    const leftArrow: InkStroke[] = [
      [{ x: 300, y: 140 }, { x: 100, y: 140 }],
      [{ x: 135, y: 105 }, { x: 100, y: 140 }, { x: 135, y: 175 }],
    ];
    expect(recognizeInkSketch(leftArrow).matches[0]?.shapeId).toBe('arrow.left');

    const upArrow: InkStroke[] = [
      [{ x: 160, y: 240 }, { x: 160, y: 60 }],
      [{ x: 125, y: 95 }, { x: 160, y: 60 }, { x: 195, y: 95 }],
    ];
    expect(recognizeInkSketch(upArrow).matches[0]?.shapeId).toBe('arrow.up');

    const downArrow: InkStroke[] = [
      [{ x: 160, y: 60 }, { x: 160, y: 240 }],
      [{ x: 125, y: 205 }, { x: 160, y: 240 }, { x: 195, y: 205 }],
    ];
    expect(recognizeInkSketch(downArrow).matches[0]?.shapeId).toBe('arrow.down');

    const doubleArrow: InkStroke[] = [
      [{ x: 80, y: 140 }, { x: 320, y: 140 }],
      [{ x: 110, y: 112 }, { x: 80, y: 140 }, { x: 110, y: 168 }],
      [{ x: 290, y: 112 }, { x: 320, y: 140 }, { x: 290, y: 168 }],
    ];
    expect(recognizeInkSketch(doubleArrow).matches[0]?.shapeId).toBe('arrow.bidirectional');

    // 5-Point Star via $P matcher
    const star: InkStroke = [];
    for (let i = 0; i <= 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const rad = i % 2 === 0 ? 80 : 32;
      star.push({ x: 180 + Math.cos(a) * rad, y: 140 + Math.sin(a) * rad });
    }
    expect(recognizeInkSketch([star]).matches[0]?.shapeId).toBe('basic.star');

    // 3D Cube via $P matcher
    const cube: InkStroke[] = [
      [{ x: 150, y: 40 }, { x: 220, y: 70 }, { x: 150, y: 100 }, { x: 80, y: 70 }, { x: 150, y: 40 }],
      [{ x: 80, y: 70 }, { x: 80, y: 160 }, { x: 150, y: 190 }, { x: 220, y: 160 }, { x: 220, y: 70 }],
      [{ x: 150, y: 100 }, { x: 150, y: 190 }],
    ];
    expect(recognizeInkSketch(cube).matches[0]?.shapeId).toBe('basic.cube');

    // Triangle
    const tri: InkStroke = [
      { x: 150, y: 40 },
      { x: 230, y: 180 },
      { x: 70, y: 180 },
      { x: 150, y: 40 },
    ];
    expect(recognizeInkSketch([tri]).matches[0]?.shapeId).toBe('basic.triangle');
  });

  it('fuses nearly touching multi-stroke open triangle endpoints cleanly', () => {
    const s1: InkStroke = [{ x: 100, y: 40 }, { x: 180, y: 160 }];
    const s2: InkStroke = [{ x: 175, y: 158 }, { x: 30, y: 160 }];
    const s3: InkStroke = [{ x: 34, y: 156 }, { x: 104, y: 44 }];
    const res = recognizeInkSketch([s1, s2, s3]);
    expect(res.beautified.svgBody).toContain('<path');
    expect(res.matches.some((m) => m.shapeId === 'net.cloud')).toBe(false);
  });

  it('handles empty input safely', () => {
    const res = recognizeInkSketch([]);
    expect(res.matches).toEqual([]);
    expect(res.syntheticVariants).toEqual([]);
    expect(res.beautified.svgBody).toBe('');
  });
});
