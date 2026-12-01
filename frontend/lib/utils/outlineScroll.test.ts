/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import {
  collectDocumentHeadings,
  matchOutlineItemTitle,
  pickActiveHeadingByScroll,
} from './outlineScroll';

const OUTLINE = [
  { id: 'h-0', title: 'Decorator Design Pattern', level: 1 },
  { id: 'h-1', title: '1. Component Interface(Coffee)', level: 2 },
  { id: 'h-2', title: '2. ConcreteComponent(PlainCoffee)', level: 2 },
  { id: 'h-3', title: '3. Decorator(CoffeeDecorator)', level: 2 },
];

describe('outlineScroll helpers', () => {
  it('matches exact headings and rejects short inline words like Decorator', () => {
    expect(matchOutlineItemTitle('1. Component Interface(Coffee)', OUTLINE)).toBe(
      '1. Component Interface(Coffee)',
    );
    expect(matchOutlineItemTitle('Decorator', OUTLINE)).toBeNull();
    expect(matchOutlineItemTitle('Design', OUTLINE)).toBeNull();
    expect(matchOutlineItemTitle('3. Decorator(CoffeeDecorator):', OUTLINE)).toBe(
      '3. Decorator(CoffeeDecorator)',
    );
  });

  it('collectDocumentHeadings skips code blocks, visual cards, and inline bold text', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <h1>Decorator Design Pattern</h1>
      <p><strong>Decorator</strong> lets you attach behavior dynamically.</p>
      <div data-visual-card="true"><h2>Decorator Design Pattern</h2></div>
      <h2>1. Component Interface(Coffee)</h2>
      <pre><code><h2>2. ConcreteComponent(PlainCoffee)</h2></code></pre>
      <p><strong>2. ConcreteComponent(PlainCoffee)</strong></p>
      <h2>3. Decorator(CoffeeDecorator)</h2>
    `;

    const collected = collectDocumentHeadings(root, OUTLINE);
    expect(collected.map((c) => c.title)).toEqual([
      'Decorator Design Pattern',
      '1. Component Interface(Coffee)',
      '2. ConcreteComponent(PlainCoffee)',
      '3. Decorator(CoffeeDecorator)',
    ]);
  });

  it('pickActiveHeadingByScroll tracks position accurately across tall sections and bottom', () => {
    // At top of document
    expect(
      pickActiveHeadingByScroll(
        [
          { title: 'Decorator Design Pattern', top: 200 },
          { title: '1. Component Interface(Coffee)', top: 450 },
          { title: '2. ConcreteComponent(PlainCoffee)', top: 1200 },
        ],
        { anchorY: 180, scrollY: 0, atBottom: false, viewportHeight: 900 },
      ),
    ).toBe('Decorator Design Pattern');

    // Scrolled past Component Interface (inside a tall code block before ConcreteComponent)
    expect(
      pickActiveHeadingByScroll(
        [
          { title: 'Decorator Design Pattern', top: -520 },
          { title: '1. Component Interface(Coffee)', top: -180 },
          { title: '2. ConcreteComponent(PlainCoffee)', top: 420 },
          { title: '3. Decorator(CoffeeDecorator)', top: 960 },
        ],
        { anchorY: 180, scrollY: 500, atBottom: false, viewportHeight: 900 },
      ),
    ).toBe('1. Component Interface(Coffee)');

    // Scrolled down until ConcreteComponent crosses anchorY
    expect(
      pickActiveHeadingByScroll(
        [
          { title: 'Decorator Design Pattern', top: -850 },
          { title: '1. Component Interface(Coffee)', top: -510 },
          { title: '2. ConcreteComponent(PlainCoffee)', top: 110 },
          { title: '3. Decorator(CoffeeDecorator)', top: 550 },
        ],
        { anchorY: 180, scrollY: 820, atBottom: false, viewportHeight: 900 },
      ),
    ).toBe('2. ConcreteComponent(PlainCoffee)');

    // At bottom of short tail section
    expect(
      pickActiveHeadingByScroll(
        [
          { title: 'Decorator Design Pattern', top: -1200 },
          { title: '1. Component Interface(Coffee)', top: -700 },
          { title: '2. ConcreteComponent(PlainCoffee)', top: -200 },
          { title: '3. Decorator(CoffeeDecorator)', top: 400 },
        ],
        { anchorY: 180, scrollY: 1300, atBottom: true, viewportHeight: 900 },
      ),
    ).toBe('3. Decorator(CoffeeDecorator)');
  });
});
