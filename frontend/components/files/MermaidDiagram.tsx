'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

interface MermaidDiagramProps {
  code: string;
}

export function MermaidDiagram({ code }: MermaidDiagramProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [svgHtml, setSvgHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;

    async function renderChart() {
      try {
        setIsLoading(true);
        setError(null);

        // Dynamically import mermaid on the client side only
        const mermaid = (await import('mermaid')).default;
        mermaid.initialize({
          startOnLoad: false,
          theme: 'neutral',
          securityLevel: 'loose',
          fontFamily: 'inherit',
          themeVariables: {
            primaryColor: '#EEF5FF',
            primaryBorderColor: '#4D96FF',
            primaryTextColor: '#2A2A32',
            lineColor: '#7A7A85',
            secondaryColor: '#FFF9E9',
            tertiaryColor: '#E9F8F0',
          },
        });

        const id = 'mermaid-' + Math.random().toString(36).substring(2, 9);
        const { svg } = await mermaid.render(id, code.trim());

        if (isMounted) {
          setSvgHtml(svg);
          setIsLoading(false);
        }
      } catch (err: unknown) {
        if (isMounted) {
          const msg = err instanceof Error ? err.message : 'Failed to render diagram';
          setError(msg);
          setIsLoading(false);
        }
      }
    }

    if (code) {
      void renderChart();
    }

    return () => {
      isMounted = false;
    };
  }, [code]);

  if (isLoading) {
    return (
      <div className="my-4 flex items-center justify-center rounded-xl border border-line bg-paper-alt p-6 text-sm text-muted">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-blue" />
        Generating interactive visual diagram…
      </div>
    );
  }

  if (error) {
    return (
      <div className="my-4 rounded-xl border border-line bg-paper-alt p-4">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
          Diagram Notation
        </div>
        <pre className="overflow-x-auto text-xs text-ink">{code}</pre>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="my-5 overflow-x-auto rounded-xl border border-line bg-card p-4 shadow-sm transition-all hover:border-blue/40"
      dangerouslySetInnerHTML={{ __html: svgHtml || '' }}
    />
  );
}
