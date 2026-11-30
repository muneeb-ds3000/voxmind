'use client';

import { Node } from '@tiptap/core';
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from '@tiptap/react';
import { Image as ImageIcon, RotateCcw } from 'lucide-react';

import { filesApi } from '@/lib/api/endpoints';

function EmbeddedDiagramNodeView({
  node,
  updateAttributes,
}: ReactNodeViewProps) {
  const index = Number(node.attrs.index ?? 1);
  const description = String(node.attrs.description ?? '');
  const originalDescription = String(node.attrs.originalDescription ?? '');
  const rawFileId = node.attrs.fileId;
  const fileId =
    typeof rawFileId === 'number' && Number.isFinite(rawFileId) && rawFileId > 0
      ? rawFileId
      : null;

  const changed = description.trim() !== originalDescription.trim();

  const updateDescription = (next: string) => {
    updateAttributes({ description: next });
  };

  return (
    <NodeViewWrapper contentEditable={false} className="my-5 select-none">
      <div className="w-full rounded-xl border-[1.5px] border-blue/25 bg-blue-wash/15 p-4 text-xs text-ink shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
          <div className="flex items-center gap-2">
            <span className="flex items-center gap-1.5 font-bold text-ink">
              <ImageIcon className="size-4 text-blue" aria-hidden="true" />
              <span>Diagram / Image {index}</span>
            </span>
            <span className="rounded-full border border-blue/20 bg-blue-wash px-2 py-0.5 text-[10px] font-semibold text-blue-ink">
              Inline Visual &amp; Analysis
            </span>
          </div>

          {changed && (
            <button
              type="button"
              onClick={() => updateDescription(originalDescription)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted transition-colors hover:bg-card hover:text-ink"
              title="Reset image description to original"
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              <span>Reset</span>
            </button>
          )}
        </div>

        <div className="mt-3.5 grid grid-cols-1 items-center gap-4 md:grid-cols-2">
          {fileId ? (
            <div className="flex min-h-[180px] max-h-[340px] items-center justify-center overflow-hidden rounded-lg border border-line bg-card p-3 shadow-2xs">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={filesApi.embeddedImageUrl(fileId, `img_${index}.png`)}
                alt={`Diagram ${index}`}
                className="h-auto max-h-[310px] w-auto max-w-full rounded object-contain"
                onError={(e) => {
                  const target = e.currentTarget;
                  if (!target.dataset.triedJpeg) {
                    target.dataset.triedJpeg = 'true';
                    target.src = filesApi.embeddedImageUrl(fileId, `img_${index}.jpeg`);
                  } else if (!target.dataset.triedJpg) {
                    target.dataset.triedJpg = 'true';
                    target.src = filesApi.embeddedImageUrl(fileId, `img_${index}.jpg`);
                  }
                }}
              />
            </div>
          ) : (
            <div className="flex h-36 items-center justify-center rounded-lg border border-line bg-paper text-muted">
              <span className="text-[11px]">Visual source mapped</span>
            </div>
          )}

          <div className="min-w-0 space-y-1.5 rounded-lg border border-line/60 bg-card p-3.5 shadow-2xs">
            <label
              htmlFor={`inline-diagram-desc-${index}`}
              className="block text-[10px] font-bold uppercase tracking-wider text-muted"
            >
              AI Visual Analysis (editable)
            </label>
            <textarea
              id={`inline-diagram-desc-${index}`}
              rows={6}
              value={description}
              onChange={(e) => updateDescription(e.target.value)}
              aria-label={`Description for diagram ${index}`}
              className="w-full resize-y rounded-lg border border-line bg-paper-alt/60 px-3 py-2 text-xs leading-relaxed text-ink focus:border-blue focus:outline-none"
            />
          </div>
        </div>
      </div>
    </NodeViewWrapper>
  );
}

export const EmbeddedDiagramExtension = Node.create({
  name: 'embeddedDiagram',
  group: 'block',
  atom: true,
  selectable: false,
  isolating: true,
  draggable: false,

  addAttributes() {
    return {
      index: {
        default: 1,
        parseHTML: (el) =>
          Number.parseInt(el.getAttribute('data-voxmind-diagram') ?? '1', 10) || 1,
        renderHTML: (attrs) => ({ 'data-voxmind-diagram': String(attrs.index ?? 1) }),
      },
      description: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-description') ?? '',
        renderHTML: (attrs) => ({ 'data-description': String(attrs.description ?? '') }),
      },
      originalDescription: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-original-description') ?? '',
        renderHTML: (attrs) => ({
          'data-original-description': String(attrs.originalDescription ?? ''),
        }),
      },
      fileId: {
        default: null,
        parseHTML: (el) => {
          const raw = el.getAttribute('data-file-id');
          if (!raw) return null;
          const n = Number.parseInt(raw, 10);
          return Number.isFinite(n) && n > 0 ? n : null;
        },
        renderHTML: (attrs) => ({
          'data-file-id': attrs.fileId ? String(attrs.fileId) : '',
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-voxmind-diagram]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', HTMLAttributes];
  },

  addNodeView() {
    return ReactNodeViewRenderer(EmbeddedDiagramNodeView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        if (!target) return false;
        if (target.tagName === 'TEXTAREA' || target.closest('button')) {
          if (
            event instanceof KeyboardEvent &&
            (event.ctrlKey || event.metaKey) &&
            event.key.toLowerCase() === 's'
          ) {
            return false;
          }
          return true;
        }
        return false;
      },
    });
  },
});
