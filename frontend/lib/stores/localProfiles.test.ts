/** @vitest-environment happy-dom */

import { beforeEach, describe, expect, it } from 'vitest';

// Relative, not `@/` — vitest runs without Next's path aliases.
import {
  getLocalProfiles,
  removeLocalProfile,
  saveLocalProfile,
} from './localProfiles';

describe('localProfiles', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('saves profiles, deduplicates by email (case-insensitive), and orders most recent first', () => {
    saveLocalProfile({ id: 1, name: 'Muneeb', email: 'muneeb@voxmind.local' });
    saveLocalProfile({ id: 2, name: 'Reviewer', email: 'reviewer@voxmind.local' });
    saveLocalProfile({ id: 1, name: 'Muneeb Ahmad', email: 'MUNEEB@VOXMIND.LOCAL' });

    const profiles = getLocalProfiles();
    expect(profiles).toHaveLength(2);
    expect(profiles[0]?.name).toBe('Muneeb Ahmad');
    expect(profiles[1]?.email).toBe('reviewer@voxmind.local');
  });

  it('removes a saved profile cleanly by email', () => {
    saveLocalProfile({ id: 1, name: 'Muneeb', email: 'muneeb@voxmind.local' });
    saveLocalProfile({ id: 2, name: 'Reviewer', email: 'reviewer@voxmind.local' });

    removeLocalProfile('MUNEEB@voxmind.local');

    const remaining = getLocalProfiles();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.email).toBe('reviewer@voxmind.local');
  });
});
