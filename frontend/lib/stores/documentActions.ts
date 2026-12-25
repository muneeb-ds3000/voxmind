'use client';

/**
 * Active-document action registry for `Ctrl+K` (`CommandPaletteModal`).
 *
 * `FileDetailView` registers its live workspace actions while mounted and
 * clears them on unmount so the command palette can surface context-aware
 * actions ("Open Diagram Studio", "Toggle Split View", "Export .docx", etc.)
 * without prop-drilling through `AppLayout`.
 */

import { create } from 'zustand';

import type { OutputMode } from '@/types/api';

export interface ActiveDocumentActions {
  fileId: number;
  filename: string;
  mode: OutputMode;
  isSplitView: boolean;
  canUseAi: boolean;
  canExport: boolean;
  toggleSplitView: () => void;
  toggleCopilot: () => void;
  openDiagramStudio: () => void;
  openStudyPack: () => void;
  openPodcast: () => void;
  openStudyNotes: () => void;
  openVersionHistory: () => void;
  exportDocx: () => void;
}

interface DocumentActionsState {
  active: ActiveDocumentActions | null;
  setActive: (actions: ActiveDocumentActions | null) => void;
}

export const useDocumentActionsStore = create<DocumentActionsState>((set) => ({
  active: null,
  setActive: (active) => set({ active }),
}));
