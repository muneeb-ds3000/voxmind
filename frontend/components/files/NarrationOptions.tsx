'use client';

/**
 * The "skip repeated section labels" switch, beside the Listen controls.
 *
 * Academic notes template every section — "1. Risk Event", then "Definition /
 * Concept", then the definition. On the page that label is a signpost your eye
 * skips; read aloud it is dead air between a section's name and its content,
 * thirteen times over in one document. With this on, a label is dropped only
 * where the heading directly above it already said where you are AND the
 * document reuses the same words elsewhere — so `Key Points` above a list
 * survives, and so does a chapter title under a chapter number.
 *
 * It sits here rather than in Settings because it is a listening choice and
 * this is where listening starts. It is nevertheless saved on the account, not
 * per document, for the same reason the narration voice is: audio is generated
 * from several entry points (this button, Regenerate, job recovery after a
 * restart) and a preference only some of them honour is a bug in waiting.
 *
 * Nothing here touches the text. The screen and the download keep every
 * heading — only the spoken form changes.
 */

import { useState } from 'react';
import { toast } from 'sonner';

import { Toggle } from '@/components/ui/Toggle';
import { userApi } from '@/lib/api/endpoints';
import { useAuthStore } from '@/lib/stores/auth';

export function NarrationOptions() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const [saving, setSaving] = useState(false);

  if (!user) return null;

  const checked = user.tts_skip_redundant_headings;

  const change = async (next: boolean) => {
    if (saving) return;
    setSaving(true);
    // Optimistic, mirroring the voice picker: a switch that lags feels broken.
    // A failure rolls back rather than leaving the UI ahead of the server.
    setUser({ ...user, tts_skip_redundant_headings: next });
    try {
      const updated = await userApi.updateSkipRedundantHeadings(user.name, next);
      setUser(updated);
    } catch {
      setUser({ ...user, tts_skip_redundant_headings: !next });
      toast.error('Couldn’t save that. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-md">
      <Toggle
        id="skip-redundant-headings"
        checked={checked}
        onChange={(next) => void change(next)}
        label="Cleaner listening"
        // Says what changes and what does not — the second half is the part
        // people worry about when a switch says it will skip something.
        description="Skips repeated section labels when reading aloud. The text itself is never changed."
      />
    </div>
  );
}
