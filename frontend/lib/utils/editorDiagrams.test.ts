import { describe, expect, it } from 'vitest';

import {
  buildEditorHtmlWithDiagrams,
  stripDiagramPlaceholders,
} from './editorDiagrams';
import { htmlToMarkdown } from './markdownHtml';

describe('editorDiagrams', () => {
  it('places diagrams inline after their contextual lead-in paragraph instead of at the end', () => {
    const body = [
      '# Decorator Design Pattern',
      '',
      "Let's understand this with the help of diagram:",
      '',
      '## Key Features of the Decorator Pattern',
      '',
      '- Dynamic Behavior Addition',
    ].join('\n');

    const html = buildEditorHtmlWithDiagrams(
      body,
      [
        {
          index: 1,
          description: 'Three concentric ovals: "Pizza", "Capsicum", and "Cheese Burst".',
        },
      ],
      42,
    );

    const leadIdx = html.indexOf('with the help of diagram:');
    const diagIdx = html.indexOf('data-voxmind-diagram="1"');
    const featIdx = html.indexOf('Key Features of the Decorator Pattern');

    expect(leadIdx).toBeGreaterThan(-1);
    expect(diagIdx).toBeGreaterThan(leadIdx);
    expect(featIdx).toBeGreaterThan(diagIdx);
    expect(html).toContain('&quot;Pizza&quot;');
    expect(html).toContain('data-file-id="42"');

    const recovered = htmlToMarkdown(stripDiagramPlaceholders(html));
    expect(recovered).not.toContain('voxmind-diagram');
    expect(recovered).toContain('# Decorator Design Pattern');
    expect(recovered).toContain('## Key Features of the Decorator Pattern');
    expect(recovered).toContain('- Dynamic Behavior Addition');
  });

  it('recovers clean Markdown when quotes and brackets appear inside descriptions', () => {
    const body = 'Intro paragraph.\n\n```\ncode_line()\n```\n\nClosing paragraph.';
    const html = buildEditorHtmlWithDiagrams(body, [
      { index: 2, description: 'Box <div class="a"> & "quotes" [ok]' },
    ]);

    const stripped = stripDiagramPlaceholders(html);
    expect(stripped).not.toContain('data-voxmind-diagram');
    const md = htmlToMarkdown(stripped);
    expect(md).toContain('Intro paragraph.');
    expect(md).toContain('Closing paragraph.');
    expect(md).not.toContain('Box <div');
  });

  it('reflows soft PDF line wraps in prose while preserving preformatted code and colon breaks', () => {
    const wrapped = [
      'Decorator Design Pattern is a structural pattern that lets you dynamically add behavior to',
      'individual objects without changing other objects of the same class. It uses decorator classes to',
      'wrap concrete components, making functionality more flexible and reusable.',
      '',
      'Diagram Important:',
      'Producer and consumer share a buffer.',
      '',
      '```python',
      'def get_cost(self):',
      '    return 2.0',
      '```',
    ].join('\n');

    const html = buildEditorHtmlWithDiagrams(wrapped);
    expect(html).toContain(
      'dynamically add behavior to individual objects without changing other objects of the same class. It uses decorator classes to wrap concrete components',
    );
    expect(html).toContain('Diagram Important:\nProducer and consumer share a buffer.');
    expect(html).toContain('def get_cost(self):\n    return 2.0');
  });
});
