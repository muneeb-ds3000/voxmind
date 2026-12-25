'use client';

/**
 * Per-account first-time interactive workspace tour state.
 *
 * Persists completion per `userId` in `localStorage` so every newly created
 * or first-time local profile on a shared PC automatically receives the guided
 * walkthrough once, while returning accounts are never interrupted again.
 */

import { create } from 'zustand';

import { tokenStore } from '../api/client';

export interface TourStep {
  id: string;
  title: string;
  body: string;
  hint?: string;
  /** CSS selector (`[data-tour="..."]`) to spotlight; omit for centered welcome card. */
  selector?: string;
  /** Fallback selector if primary selector is not mounted on the current route. */
  fallbackSelector?: string;
  /** Preferred popover placement relative to the spotlighted element. */
  placement?: 'right' | 'bottom' | 'left' | 'top' | 'center';
}

export const WORKSPACE_TOUR_STEPS: readonly TourStep[] = [
  {
    id: 'welcome',
    title: 'Welcome to VoxMind',
    body: 'Everything you upload, summarize, diagram, and listen to runs 100% locally on your computer — zero cloud uploads and full privacy across local profiles.',
    hint: 'Take a 30-second tour of the workspace, or skip anytime.',
    placement: 'center',
  },
  {
    id: 'upload',
    title: 'Drop any document or image',
    body: 'Drag PDFs, Word docs, PowerPoints, EPUBs, or scanned photos here — or click "Try sample document" to test Summarize, Explain, Split View, Audio Narration, Study Packs, and Podcasts immediately.',
    selector: '[data-tour="upload-zone"]',
    fallbackSelector: '[data-tour="nav-home"]',
    placement: 'top',
  },
  {
    id: 'library',
    title: 'My Documents & Subject Folders',
    body: 'Organize notes into color-coded Subject Folders, toggle Minimal vs. Page-1 Preview cards, search full text across every file, or ask Cross-Document Folder AI.',
    selector: '[data-tour="nav-files"]',
    placement: 'right',
  },
  {
    id: 'diagrams',
    title: 'Visual Diagram Studio',
    body: 'Build or AI-generate flowcharts, UML, ERD, and architecture diagrams locally, sketch custom shapes with Ink-to-Shape, and export crisp PNG, SVG, or editable .voxdiagram files.',
    selector: '[data-tour="nav-diagrams"]',
    placement: 'right',
  },
  {
    id: 'topbar',
    title: 'Themes, Shortcuts, Bell & Lock',
    body: 'Switch between 6 reading themes, press Ctrl+K from anywhere to jump to files or run active-document actions, track downloads in the bell, or press Ctrl+Shift+L to lock your workspace.',
    selector: '[data-tour="topbar-actions"]',
    placement: 'bottom',
  },
  {
    id: 'settings',
    title: 'Performance, Voices & Hardware',
    body: 'Tune Kokoro or Express voices, pronunciation rules, and GPU/CPU speed boosters anytime in Settings → Performance. You can replay this tour anytime from Shortcuts (?) or Settings → About.',
    selector: '[data-tour="nav-settings"]',
    placement: 'right',
  },
] as const;

const TOUR_STORAGE_PREFIX = 'voxmind.tour.v1:user:';

export function tourStorageKey(userId: number): string {
  return `${TOUR_STORAGE_PREFIX}${userId}`;
}

export function hasCompletedWorkspaceTour(userId: number | null | undefined): boolean {
  if (typeof window === 'undefined' || typeof userId !== 'number') return true;
  try {
    return window.localStorage.getItem(tourStorageKey(userId)) === 'done';
  } catch {
    return true;
  }
}

export function markWorkspaceTourCompleted(userId: number | null | undefined): void {
  if (typeof window === 'undefined' || typeof userId !== 'number') return;
  try {
    window.localStorage.setItem(tourStorageKey(userId), 'done');
  } catch {
    /* ignore storage quota / privacy mode failures */
  }
}

interface TourState {
  open: boolean;
  stepIndex: number;
  activeUserId: number | null;
  startIfFirstTime: (userId: number) => boolean;
  replay: (userId: number) => void;
  next: () => void;
  back: () => void;
  goTo: (index: number) => void;
  finish: () => void;
  skip: () => void;
  resetForSignOut: () => void;
}

export const useTourStore = create<TourState>((set, get) => ({
  open: false,
  stepIndex: 0,
  activeUserId: null,

  startIfFirstTime: (userId) => {
    if (get().open || hasCompletedWorkspaceTour(userId)) {
      return false;
    }
    set({ open: true, stepIndex: 0, activeUserId: userId });
    return true;
  },

  replay: (userId) => {
    set({ open: true, stepIndex: 0, activeUserId: userId });
  },

  next: () => {
    const { stepIndex } = get();
    if (stepIndex >= WORKSPACE_TOUR_STEPS.length - 1) {
      get().finish();
      return;
    }
    set({ stepIndex: stepIndex + 1 });
  },

  back: () => {
    set((s) => ({ stepIndex: Math.max(0, s.stepIndex - 1) }));
  },

  goTo: (index) => {
    const clamped = Math.max(0, Math.min(WORKSPACE_TOUR_STEPS.length - 1, index));
    set({ stepIndex: clamped });
  },

  finish: () => {
    const uid = get().activeUserId;
    if (uid !== null) {
      markWorkspaceTourCompleted(uid);
    }
    set({ open: false, stepIndex: 0 });
  },

  skip: () => {
    const uid = get().activeUserId;
    if (uid !== null) {
      markWorkspaceTourCompleted(uid);
    }
    set({ open: false, stepIndex: 0 });
  },

  resetForSignOut: () => {
    set({ open: false, stepIndex: 0, activeUserId: null });
  },
}));

tokenStore.onClear?.(() => {
  useTourStore.getState().resetForSignOut();
});
