'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Lock, LogOut } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { Avatar } from '@/components/layout/Avatar';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { PasswordField } from '@/components/ui/Input';
import { ApiError } from '@/lib/api/client';
import { authApi } from '@/lib/api/endpoints';
import { useAvatarUrl } from '@/lib/hooks/queries';
import { useAudioStore } from '@/lib/stores/audio';
import { useAuthStore } from '@/lib/stores/auth';
import { useLockStore } from '@/lib/stores/lock';

export function WorkspaceLockOverlay() {
  const locked = useLockStore((s) => s.locked);
  const unlock = useLockStore((s) => s.unlock);
  const user = useAuthStore((s) => s.user);
  const signIn = useAuthStore((s) => s.signIn);
  const signOut = useAuthStore((s) => s.signOut);
  const avatarUrl = useAvatarUrl(user?.has_avatar ?? false);
  const queryClient = useQueryClient();
  const router = useRouter();

  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!locked || !user) return;
    useAudioStore.getState().setPlaying(false);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.requestAnimationFrame(() => {
      passwordInputRef.current?.focus();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // Block background workspace shortcuts (Ctrl+F, Ctrl+H, Ctrl+K, etc.) while locked
      // while allowing standard clipboard/select-all inside the password input.
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        const allowedEditKey = k === 'a' || k === 'c' || k === 'v' || k === 'x' || k === 'z';
        if (!allowedEditKey) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (!active || active === first || !dialogRef.current.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !dialogRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [locked, user]);

  if (!locked || !user) return null;

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError('Enter your password to unlock.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const token = await authApi.login(user.email, password);
      await signIn(token.access_token);
      setPassword('');
      unlock();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setPassword('');
        window.requestAnimationFrame(() => passwordInputRef.current?.focus());
      }
      setError(
        err instanceof ApiError && err.status === 401
          ? 'Incorrect password. Try again.'
          : 'Could not unlock right now.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchProfile = async () => {
    setPassword('');
    setError(null);
    unlock();
    await signOut();
    queryClient.clear();
    router.replace('/login');
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Workspace locked"
      className="fixed inset-x-0 bottom-0 top-[var(--desktop-tb-h,0px)] z-[130] flex items-center justify-center bg-paper/95 p-4 backdrop-blur-md"
    >
      <Card className="w-full max-w-sm p-6 sm:p-7">
        <div className="flex flex-col items-center text-center">
          <Avatar name={user.name} userId={user.id} size="lg" src={avatarUrl} />
          <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-blue-wash px-2.5 py-1 text-[11px] font-semibold text-blue-ink">
            <Lock className="size-3" aria-hidden="true" />
            Workspace locked
          </span>
          <h2 className="mt-2 font-display text-h2 font-bold text-ink">
            {user.name}
          </h2>
          <p className="text-caption text-muted">{user.email}</p>
        </div>

        <form onSubmit={(e) => void handleUnlock(e)} className="mt-5 space-y-4">
          <PasswordField
            ref={passwordInputRef}
            label="Password"
            autoComplete="current-password"
            placeholder="Enter password to unlock"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={error}
            autoFocus
          />

          <Button type="submit" fullWidth loading={busy}>
            Unlock workspace
          </Button>
        </form>

        <div className="mt-4 border-t border-line pt-3 text-center">
          <button
            type="button"
            onClick={() => void handleSwitchProfile()}
            className="inline-flex items-center gap-1.5 text-caption font-semibold text-coral-ink hover:underline"
          >
            <LogOut className="size-3.5" aria-hidden="true" />
            Switch profile / Sign out
          </button>
        </div>
      </Card>
    </div>
  );
}
