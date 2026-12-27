/** @vitest-environment happy-dom */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  clearSkippedImages,
  isImageAnalysisSkipped,
  setSkippedImagesUser,
  skipImageAnalysis,
  unskipImageAnalysis,
} from './skippedImages';

describe('skippedImages persistent per-account store', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    setSkippedImagesUser(null);
  });

  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    setSkippedImagesUser(null);
  });

  it('persists skipped file IDs in localStorage per account across reloads', () => {
    setSkippedImagesUser(42);
    expect(isImageAnalysisSkipped(101)).toBe(false);

    skipImageAnalysis(101);
    expect(isImageAnalysisSkipped(101)).toBe(true);
    expect(window.localStorage.getItem('voxmind.skippedImages.v2:user:42')).toBe(
      '[101]',
    );

    // Simulate a fresh session / account re-bind
    setSkippedImagesUser(null);
    expect(isImageAnalysisSkipped(101)).toBe(false);
    setSkippedImagesUser(42);
    expect(isImageAnalysisSkipped(101)).toBe(true);
  });

  it('isolates skipped state between separate local accounts', () => {
    setSkippedImagesUser(1);
    skipImageAnalysis(7);
    expect(isImageAnalysisSkipped(7)).toBe(true);

    setSkippedImagesUser(2);
    expect(isImageAnalysisSkipped(7)).toBe(false);
    skipImageAnalysis(9);
    expect(isImageAnalysisSkipped(9)).toBe(true);

    setSkippedImagesUser(1);
    expect(isImageAnalysisSkipped(7)).toBe(true);
    expect(isImageAnalysisSkipped(9)).toBe(false);
  });

  it('supports unskipping on Analyze images and redo, and cleanup on file delete', () => {
    setSkippedImagesUser(5);
    skipImageAnalysis(10);
    skipImageAnalysis(11);
    skipImageAnalysis(12);

    unskipImageAnalysis(11);
    expect(isImageAnalysisSkipped(10)).toBe(true);
    expect(isImageAnalysisSkipped(11)).toBe(false);
    expect(isImageAnalysisSkipped(12)).toBe(true);

    // Re-skipping works cleanly again
    skipImageAnalysis(11);
    expect(isImageAnalysisSkipped(11)).toBe(true);

    clearSkippedImages([10, 12]);
    expect(isImageAnalysisSkipped(10)).toBe(false);
    expect(isImageAnalysisSkipped(11)).toBe(true);
    expect(isImageAnalysisSkipped(12)).toBe(false);
  });

  it('migrates legacy sessionStorage skips into localStorage once', () => {
    window.sessionStorage.setItem('voxmind.skippedImages.v1', JSON.stringify([88, 99]));
    setSkippedImagesUser(7);

    expect(isImageAnalysisSkipped(88)).toBe(true);
    expect(isImageAnalysisSkipped(99)).toBe(true);
    expect(window.sessionStorage.getItem('voxmind.skippedImages.v1')).toBeNull();
  });
});
