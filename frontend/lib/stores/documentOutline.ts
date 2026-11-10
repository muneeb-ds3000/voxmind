'use client';

/**
 * Global document outline & telemetry store.
 *
 * Provides reactive document section outline and study telemetry to the
 * persistent desktop sidebar (Sidebar.tsx) and mobile drawer while a reader
 * is active on `/app/files/[id]`.
 *
 * When navigating away or unmounting, the outline is cleanly cleared, ensuring
 * the sidebar gracefully reverts to its default compact navigation state.
 */

import { create } from 'zustand';

export interface OutlineItem {
  id: string;
  title: string;
  level: number;
}

export interface DocumentStats {
  words: number;
  readMins: number;
  listenMins: number;
  pages: number | null;
  headingsCount: number;
}

interface DocumentOutlineState {
  fileId: number | null;
  filename: string | null;
  items: OutlineItem[];
  stats: DocumentStats | null;
  activeHeading: string | null;
  scrollToHeading: ((heading: string) => void) | null;

  setDocumentOutline: (data: {
    fileId: number;
    filename: string;
    items: OutlineItem[];
    stats: DocumentStats;
    scrollToHeading: (heading: string) => void;
  }) => void;
  setActiveHeading: (heading: string | null) => void;
  clearDocumentOutline: () => void;
}

export const useDocumentOutlineStore = create<DocumentOutlineState>((set) => ({
  fileId: null,
  filename: null,
  items: [],
  stats: null,
  activeHeading: null,
  scrollToHeading: null,

  setDocumentOutline: (data) =>
    set({
      fileId: data.fileId,
      filename: data.filename,
      items: data.items,
      stats: data.stats,
      scrollToHeading: data.scrollToHeading,
    }),
  setActiveHeading: (activeHeading) => set({ activeHeading }),
  clearDocumentOutline: () =>
    set({
      fileId: null,
      filename: null,
      items: [],
      stats: null,
      activeHeading: null,
      scrollToHeading: null,
    }),
}));
