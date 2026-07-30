'use client';

import { Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { Avatar } from '@/components/layout/Avatar';
import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import { useAvatarUrl, useRemoveAvatar, useUploadAvatar } from '@/lib/hooks/queries';
import { useAuthStore } from '@/lib/stores/auth';

// Mirrors the server's ALLOWED_CONTENT_TYPES. Checking here too turns a 400 into
// an instant message instead of a round trip.
const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
const MAX_MB = 5;

/**
 * Upload, replace, or remove the profile picture (§5.12).
 *
 * The initials avatar is the default and the fallback, so removing a picture is a
 * normal action rather than a destructive one — nothing is lost, the account just
 * goes back to its generated initials.
 *
 * The server re-encodes whatever is uploaded to a square PNG, which is what
 * strips EXIF. The preview here is only a local echo of the chosen file; what is
 * stored is always the server's normalized version.
 */
export function AvatarPanel() {
  const user = useAuthStore((s) => s.user);
  const avatarUrl = useAvatarUrl(user?.has_avatar ?? false);
  const upload = useUploadAvatar();
  const remove = useRemoveAvatar();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  if (!user) return null;

  const busy = upload.isPending || remove.isPending;

  const choose = async (file: File | undefined) => {
    if (!file) return;

    if (!ACCEPT.split(',').includes(file.type)) {
      toast.error('Choose a PNG, JPEG, WebP, or GIF image.');
      return;
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      toast.error(`Images must be under ${MAX_MB} MB.`);
      return;
    }

    // Optimistic local preview so the change feels immediate; replaced by the
    // server's normalized version once the upload lands.
    const localUrl = URL.createObjectURL(file);
    setPreview(localUrl);

    try {
      const updated = await upload.mutateAsync(file);
      useAuthStore.getState().setUser(updated);
      toast.success('Profile picture updated.');
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'That image could not be saved.',
      );
    } finally {
      URL.revokeObjectURL(localUrl);
      setPreview(null);
      if (inputRef.current) inputRef.current.value = '';   // allow re-picking the same file
    }
  };

  const clear = async () => {
    try {
      const updated = await remove.mutateAsync();
      useAuthStore.getState().setUser(updated);
      toast.success('Back to your initials.');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not remove it.');
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-5">
      <Avatar
        name={user.name}
        userId={user.id}
        size="lg"
        src={preview ?? avatarUrl}
        className="size-20"
      />

      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            loading={upload.isPending}
            leadingIcon={<Upload className="size-4" aria-hidden="true" />}
            onClick={() => inputRef.current?.click()}
          >
            {user.has_avatar ? 'Change picture' : 'Upload a picture'}
          </Button>

          {user.has_avatar && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              loading={remove.isPending}
              leadingIcon={<Trash2 className="size-4" aria-hidden="true" />}
              onClick={() => void clear()}
            >
              Remove
            </Button>
          )}
        </div>

        <p className="text-caption text-muted">
          PNG, JPEG, WebP, or GIF, up to {MAX_MB} MB. It&rsquo;s cropped to a
          square and stored on this device — never uploaded anywhere else.
        </p>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => void choose(e.target.files?.[0])}
      />
    </div>
  );
}
