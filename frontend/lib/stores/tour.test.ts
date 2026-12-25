/** @vitest-environment happy-dom */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { tokenStore } from '../api/client';
import {
  hasCompletedWorkspaceTour,
  markWorkspaceTourCompleted,
  tourStorageKey,
  useTourStore,
  WORKSPACE_TOUR_STEPS,
} from './tour';

describe('useTourStore (per-account first-time workspace tour)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useTourStore.setState({ open: false, stepIndex: 0, activeUserId: null });
  });

  afterEach(() => {
    window.localStorage.clear();
    useTourStore.setState({ open: false, stepIndex: 0, activeUserId: null });
  });

  it('auto-starts once per account and isolates completion across local profiles', () => {
    expect(hasCompletedWorkspaceTour(101)).toBe(false);
    expect(hasCompletedWorkspaceTour(202)).toBe(false);

    // Account 101 starts and completes the tour
    expect(useTourStore.getState().startIfFirstTime(101)).toBe(true);
    expect(useTourStore.getState().open).toBe(true);
    expect(useTourStore.getState().stepIndex).toBe(0);

    useTourStore.getState().next();
    expect(useTourStore.getState().stepIndex).toBe(1);
    useTourStore.getState().back();
    expect(useTourStore.getState().stepIndex).toBe(0);

    useTourStore.getState().goTo(WORKSPACE_TOUR_STEPS.length - 1);
    useTourStore.getState().next(); // finishes on last step
    expect(useTourStore.getState().open).toBe(false);
    expect(hasCompletedWorkspaceTour(101)).toBe(true);
    expect(window.localStorage.getItem(tourStorageKey(101))).toBe('done');

    // Account 101 will not auto-start again
    expect(useTourStore.getState().startIfFirstTime(101)).toBe(false);

    // Account 202 on the same PC STILL gets the first-time tour
    expect(hasCompletedWorkspaceTour(202)).toBe(false);
    expect(useTourStore.getState().startIfFirstTime(202)).toBe(true);
    expect(useTourStore.getState().open).toBe(true);
    expect(useTourStore.getState().activeUserId).toBe(202);
  });

  it('closes without marking completed on sign-out and supports replay', () => {
    useTourStore.getState().startIfFirstTime(303);
    expect(useTourStore.getState().open).toBe(true);

    // Signing out closes the tour without falsely marking Account 303 as completed
    tokenStore.clear();
    expect(useTourStore.getState().open).toBe(false);
    expect(hasCompletedWorkspaceTour(303)).toBe(false);

    // Completed accounts can still replay manually anytime
    markWorkspaceTourCompleted(303);
    expect(hasCompletedWorkspaceTour(303)).toBe(true);
    useTourStore.getState().replay(303);
    expect(useTourStore.getState().open).toBe(true);
    expect(useTourStore.getState().stepIndex).toBe(0);
  });
});
