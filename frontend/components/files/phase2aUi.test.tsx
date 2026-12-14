import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// Vitest runs without Next's `@/` path alias; map local transitive modules directly.
vi.mock('@/lib/utils/cn', () => import('../../lib/utils/cn'));
vi.mock('@/lib/utils/routes', () => import('../../lib/utils/routes'));
vi.mock('@/lib/utils/format', () => import('../../lib/utils/format'));
vi.mock('@/lib/utils/apiBaseUrl', () => import('../../lib/utils/apiBaseUrl'));
vi.mock('@/lib/utils/parseExtractedText', () => import('../../lib/utils/parseExtractedText'));
vi.mock('@/lib/utils/pipelineLabels', () => import('../../lib/utils/pipelineLabels'));
vi.mock('@/lib/api/client', () => import('../../lib/api/client'));
vi.mock('@/lib/api/mediaToken', () => import('../../lib/api/mediaToken'));
vi.mock('@/lib/api/endpoints', () => import('../../lib/api/endpoints'));
vi.mock('@/components/ui/Button', () => import('../ui/Button'));
// Modal renders via createPortal after a client useEffect; render inline for SSR markup assertions.
vi.mock('@/components/ui/Modal', () => ({
  Modal: ({
    open,
    title,
    description,
    children,
    footer,
  }: {
    open: boolean;
    title: string;
    description?: string;
    children?: ReactNode;
    footer?: ReactNode;
  }) =>
    open
      ? createElement(
          'div',
          { role: 'dialog' },
          createElement('h2', null, title),
          description ? createElement('p', null, description) : null,
          children,
          footer,
        )
      : null,
}));

import { ApiError } from '../../lib/api/client';
import type { FileDetail } from '../../types/api';

import { DuplicateFileModal, isDuplicateFileError } from './DuplicateFileModal';
import { PipelineStepper } from './PipelineStepper';
import { UnderstandingConfigPanel } from './UnderstandingConfigPanel';

describe('DuplicateFileModal & helper', () => {
  it('identifies DUPLICATE_FILE ApiError payloads and renders action buttons', () => {
    const dupErr = new ApiError({
      status: 409,
      message: 'Already uploaded',
      code: 'DUPLICATE_FILE',
      data: {
        existing_file: {
          id: 7,
          original_filename: 'kafka.pdf',
          size_bytes: 2048,
          created_at: new Date().toISOString(),
          status: 'COMPLETED',
        },
      },
    });
    expect(isDuplicateFileError(dupErr)).toBe(true);
    expect(isDuplicateFileError(new ApiError({ status: 400, message: 'Bad' }))).toBe(false);

    const html = renderToStaticMarkup(
      createElement(DuplicateFileModal, {
        open: true,
        filename: 'kafka-copy.pdf',
        existing: dupErr.data.existing_file as {
          id: number;
          original_filename: string;
          size_bytes: number;
          created_at: string;
          status: 'COMPLETED';
        },
        onOpenExisting: () => {},
        onUploadCopy: () => {},
        onClose: () => {},
      }),
    );
    expect(html).toContain('kafka.pdf');
    expect(html).toContain('Open existing');
    expect(html).toContain('Upload copy anyway');
    expect(html).toContain('Cancel');
  });
});

describe('UnderstandingConfigPanel Explain scope UI', () => {
  it('renders Full document, Page range, and Sections selectors in explain mode', () => {
    const html = renderToStaticMarkup(
      createElement(UnderstandingConfigPanel, {
        mode: 'explain',
        hasContent: false,
        isLoading: false,
        pageCount: 12,
        extractedHeadings: ['Introduction', 'Decorator Pattern'],
        onGenerate: () => {},
      }),
    );
    expect(html).toContain('Scope');
    expect(html).toContain('Full document');
    expect(html).toContain('Page range');
    expect(html).toContain('Sections');
  });
});

describe('PipelineStepper cancel control', () => {
  it('renders a Cancel button when processing and onCancel is provided', () => {
    const runningFile = {
      id: 1,
      original_filename: 'notes.pdf',
      file_type: 'pdf',
      category: 'document',
      size_bytes: 1024,
      page_count: 5,
      status: 'SUMMARIZING',
      error_message: null,
      created_at: new Date().toISOString(),
      extracted_text: 'Body',
      summary_text: null,
      explanation_text: null,
      image_descriptions: null,
      images_analyzed: false,
      images_analyzed_count: 0,
      has_embedded_images: false,
    } as unknown as FileDetail;

    const html = renderToStaticMarkup(
      createElement(PipelineStepper, {
        file: runningFile,
        tier: 'B',
        mode: 'summarize',
        onCancel: () => {},
      }),
    );
    expect(html).toContain('aria-label="Cancel active task"');
    expect(html).toContain('Cancel');
  });

  it('renders Queued badge when waiting behind another AI job and ETA when determinate', () => {
    const runningFile = {
      id: 2,
      original_filename: 'kafka.pdf',
      file_type: 'pdf',
      category: 'document',
      size_bytes: 2048,
      page_count: 100,
      status: 'SUMMARIZING',
      error_message: null,
      created_at: new Date().toISOString(),
      extracted_text: 'Body',
      embedded_image_count: 0,
    } as unknown as FileDetail;

    const queuedHtml = renderToStaticMarkup(
      createElement(PipelineStepper, {
        file: runningFile,
        tier: 'B',
        mode: 'summarize',
        onCancel: () => {},
        jobProgress: {
          stage: 'Queued (#1) — waiting for Analyzing images',
          current: 0,
          total: 1,
          determinate: false,
          elapsed_seconds: 4,
          eta_seconds: null,
          done: false,
          queued: true,
          queue_position: 1,
          waiting_for: 'Analyzing images',
        },
      }),
    );
    expect(queuedHtml).toContain('Queued #1');
    expect(queuedHtml).toContain('waiting for Analyzing images');

    const etaHtml = renderToStaticMarkup(
      createElement(PipelineStepper, {
        file: runningFile,
        tier: 'B',
        mode: 'summarize',
        jobProgress: {
          stage: 'Summarizing',
          current: 3,
          total: 10,
          determinate: true,
          elapsed_seconds: 15,
          eta_seconds: 42,
          done: false,
          queued: false,
        },
      }),
    );
    expect(etaHtml).toContain('30%');
    expect(etaHtml).toContain('~42s left');
  });
});
