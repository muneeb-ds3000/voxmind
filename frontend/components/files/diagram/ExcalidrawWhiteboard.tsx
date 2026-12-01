'use client';

import '@excalidraw/excalidraw/index.css';

import {
  convertToExcalidrawElements,
  Excalidraw,
  exportToBlob,
  exportToSvg,
  getSceneVersion,
} from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import { toast } from 'sonner';

import type {
  DiagramEdgeSpec,
  DiagramNodeSpec,
  DiagramWhiteboardState,
} from '@/lib/api/endpoints';
import {
  buildExcalidrawSkeletonFromFlow,
  type ExcalidrawSkeletonNode,
} from '@/lib/utils/diagramLayout';

if (typeof window !== 'undefined') {
  (
    window as Window & { EXCALIDRAW_ASSET_PATH?: string }
  ).EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/';
}

export interface ExcalidrawWhiteboardHandle {
  getWhiteboardState: () => DiagramWhiteboardState;
  loadFromFlowGraph: (nodes: DiagramNodeSpec[], edges: DiagramEdgeSpec[]) => void;
  exportPng: (fileStem: string) => Promise<void>;
  exportSvg: (fileStem: string) => Promise<void>;
  copyPng: () => Promise<void>;
}

interface ExcalidrawWhiteboardProps {
  initialState: DiagramWhiteboardState;
  isDark: boolean;
  onDirtyChange: () => void;
  pendingFlowTransfer?: {
    nodes: DiagramNodeSpec[];
    edges: DiagramEdgeSpec[];
  } | null;
  onPendingTransferApplied?: () => void;
}

function triggerDownloadUrl(url: string, filename: string) {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  if (url.startsWith('blob:')) {
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

export const ExcalidrawWhiteboard = forwardRef<
  ExcalidrawWhiteboardHandle,
  ExcalidrawWhiteboardProps
>(function ExcalidrawWhiteboard(
  {
    initialState,
    isDark,
    onDirtyChange,
    pendingFlowTransfer,
    onPendingTransferApplied,
  },
  ref,
) {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const lastVersionRef = useRef<number>(-1);
  const initialRef = useRef(initialState);
  const pendingTransferRef = useRef(pendingFlowTransfer ?? null);
  pendingTransferRef.current = pendingFlowTransfer ?? null;

  const getNonDeleted = useCallback(() => {
    const api = apiRef.current;
    if (!api) return [];
    return api.getSceneElements().filter((el) => !el.isDeleted);
  }, []);

  const applyFlowTransferToApi = useCallback(
    (
      api: ExcalidrawImperativeAPI,
      nodes: DiagramNodeSpec[],
      edges: DiagramEdgeSpec[],
    ) => {
      const skeleton: ExcalidrawSkeletonNode[] = buildExcalidrawSkeletonFromFlow(
        nodes,
        edges,
      );
      const converted = convertToExcalidrawElements(
        skeleton as Parameters<typeof convertToExcalidrawElements>[0],
        { regenerateIds: true },
      );
      lastVersionRef.current = getSceneVersion(converted);
      api.updateScene({ elements: converted });
      if (converted.length > 0) {
        window.requestAnimationFrame(() => {
          api.scrollToContent(converted, { fitToContent: true });
        });
      }
      onDirtyChange();
    },
    [onDirtyChange],
  );

  useEffect(() => {
    const api = apiRef.current;
    if (!api || !pendingFlowTransfer) return;
    applyFlowTransferToApi(
      api,
      pendingFlowTransfer.nodes,
      pendingFlowTransfer.edges,
    );
    pendingTransferRef.current = null;
    onPendingTransferApplied?.();
  }, [applyFlowTransferToApi, onPendingTransferApplied, pendingFlowTransfer]);

  useImperativeHandle(
    ref,
    () => ({
      getWhiteboardState: (): DiagramWhiteboardState => {
        const api = apiRef.current;
        if (!api) {
          return initialRef.current;
        }
        const elements = api.getSceneElements().filter((el) => !el.isDeleted);
        const appState = api.getAppState();
        return {
          elements: elements.map((el) => ({ ...el })),
          app_state: {
            viewBackgroundColor: appState.viewBackgroundColor,
            gridSize: appState.gridSize,
          },
        };
      },

      loadFromFlowGraph: (nodes: DiagramNodeSpec[], edges: DiagramEdgeSpec[]) => {
        const api = apiRef.current;
        if (!api) return;
        applyFlowTransferToApi(api, nodes, edges);
      },

      exportPng: async (fileStem: string) => {
        const api = apiRef.current;
        const elements = getNonDeleted();
        if (!api || elements.length === 0) {
          toast.error('Draw or generate shapes before exporting.');
          return;
        }
        const blob = await exportToBlob({
          elements,
          appState: {
            ...api.getAppState(),
            exportWithDarkMode: isDark,
          },
          files: api.getFiles(),
          mimeType: 'image/png',
        });
        const url = URL.createObjectURL(blob);
        triggerDownloadUrl(url, `${fileStem || 'whiteboard'}.png`);
      },

      exportSvg: async (fileStem: string) => {
        const api = apiRef.current;
        const elements = getNonDeleted();
        if (!api || elements.length === 0) {
          toast.error('Draw or generate shapes before exporting.');
          return;
        }
        const svgEl = await exportToSvg({
          elements,
          appState: {
            ...api.getAppState(),
            exportWithDarkMode: isDark,
          },
          files: api.getFiles(),
        });
        const xml = new XMLSerializer().serializeToString(svgEl);
        const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        triggerDownloadUrl(url, `${fileStem || 'whiteboard'}.svg`);
      },

      copyPng: async () => {
        const api = apiRef.current;
        const elements = getNonDeleted();
        if (!api || elements.length === 0) {
          toast.error('Draw or generate shapes before copying.');
          return;
        }
        const blob = await exportToBlob({
          elements,
          appState: {
            ...api.getAppState(),
            exportWithDarkMode: isDark,
          },
          files: api.getFiles(),
          mimeType: 'image/png',
        });
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': blob }),
        ]);
        toast.success('Copied whiteboard PNG to clipboard.');
      },
    }),
    [applyFlowTransferToApi, getNonDeleted, isDark],
  );

  return (
    <div className="relative h-full min-h-0 w-full flex-1 overflow-hidden">
      <Excalidraw
        excalidrawAPI={(api) => {
          apiRef.current = api;
          const queued = pendingTransferRef.current;
          if (queued) {
            pendingTransferRef.current = null;
            applyFlowTransferToApi(api, queued.nodes, queued.edges);
            onPendingTransferApplied?.();
            return;
          }
          const initialEls = initialRef.current.elements;
          if (Array.isArray(initialEls) && initialEls.length > 0) {
            lastVersionRef.current = getSceneVersion(
              initialEls as unknown as Parameters<typeof getSceneVersion>[0],
            );
          } else {
            lastVersionRef.current = 0;
          }
        }}
        initialData={{
          elements: (initialState.elements ?? []) as unknown as Parameters<
            typeof getSceneVersion
          >[0],
          appState: {
            ...(initialState.app_state ?? {}),
            theme: isDark ? 'dark' : 'light',
          },
        }}
        theme={isDark ? 'dark' : 'light'}
        onChange={(elements) => {
          const version = getSceneVersion(elements);
          if (lastVersionRef.current >= 0 && version !== lastVersionRef.current) {
            lastVersionRef.current = version;
            onDirtyChange();
          }
        }}
        UIOptions={{
          canvasActions: {
            export: false,
            loadScene: false,
            saveAsImage: false,
            saveToActiveFile: false,
          },
        }}
      />
    </div>
  );
});
