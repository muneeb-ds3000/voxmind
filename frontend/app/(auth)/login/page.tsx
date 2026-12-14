'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';

import { DesktopOnboardingDeck } from '@/components/auth/DesktopOnboardingDeck';
import { Avatar } from '@/components/layout/Avatar';
import { MagneticWrap } from '@/components/marketing/MagneticWrap';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input, PasswordField } from '@/components/ui/Input';
import { FadeInView } from '@/components/ui/Motion';
import { ApiError } from '@/lib/api/client';
import { authApi } from '@/lib/api/endpoints';
import { useAuthStore } from '@/lib/stores/auth';
import {
  getLocalProfiles,
  removeLocalProfile,
  type LocalProfile,
} from '@/lib/stores/localProfiles';
import { cn } from '@/lib/utils/cn';
import { loginSchema, type LoginValues } from '@/lib/validation/auth';

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginWorkspaceEntry />
    </Suspense>
  );
}

function LoginWorkspaceEntry() {
  const router = useRouter();
  const params = useSearchParams();
  const signIn = useAuthStore((s) => s.signIn);
  const [formError, setFormError] = useState<string | null>(null);
  const [dismissedExpired, setDismissedExpired] = useState(false);
  const [profiles, setProfiles] = useState<LocalProfile[]>([]);
  const [selectedEmail, setSelectedEmail] = useState<string | null>(null);

  const nextPath = params.get('next');
  const sessionExpired = params.get('expired') === '1';
  const passwordChanged = params.get('reset') === '1';
  const openFormDirectly = Boolean(
    params.get('form') === '1' ||
      sessionExpired ||
      passwordChanged ||
      params.get('verified') === '1' ||
      nextPath,
  );
  const rawSlide = Number(params.get('slide'));
  const initialSlide: 0 | 1 | 2 = rawSlide === 2 ? 2 : rawSlide === 1 ? 1 : 0;

  const [view, setView] = useState<'slides' | 'form'>(
    openFormDirectly ? 'form' : 'slides',
  );
  const [returnSlide, setReturnSlide] = useState<0 | 1 | 2>(initialSlide);

  const {
    register,
    handleSubmit,
    setValue,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    mode: 'onTouched',
  });

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      setProfiles(getLocalProfiles());
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const handleSelectProfile = (profile: LocalProfile) => {
    setSelectedEmail(profile.email);
    setValue('email', profile.email, { shouldValidate: true });
    setView('form');
    window.requestAnimationFrame(() => {
      setFocus('password');
    });
  };

  const handleForgetProfile = (email: string) => {
    removeLocalProfile(email);
    setProfiles(getLocalProfiles());
    if (selectedEmail?.toLowerCase() === email.toLowerCase()) {
      setSelectedEmail(null);
    }
  };

  const onSubmit = async (values: LoginValues) => {
    setFormError(null);
    setDismissedExpired(true);
    try {
      const token = await authApi.login(values.email, values.password);
      await signIn(token.access_token);
      router.replace(nextPath ?? '/app');
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === 'EMAIL_NOT_VERIFIED') {
          const email = (error.data.email as string | undefined) ?? values.email;
          router.push(`/verify-email?email=${encodeURIComponent(email)}&pending=1`);
          return;
        }
        if (error.status === 401) {
          setValue('password', '', { shouldValidate: false });
          window.requestAnimationFrame(() => setFocus('password'));
        }
        setFormError(
          error.status === 401
            ? 'Email or password is incorrect.'
            : error.message,
        );
        return;
      }
      setFormError('Something went wrong. Try again.');
    }
  };

  if (view === 'slides') {
    return (
      <div className="flex w-full max-w-[1440px] flex-1 flex-col justify-center 2xl:max-w-[1560px]">
        <DesktopOnboardingDeck
          initialSlide={returnSlide}
          onOpenLogin={() => setView('form')}
          onOpenSignup={() => router.push('/signup')}
        />
      </div>
    );
  }

  return (
    <FadeInView y={14} className="mx-auto w-full max-w-[480px]">
      <Card className="p-7 sm:p-10">
        <button
          type="button"
          onClick={() => {
            setReturnSlide(2);
            setView('slides');
          }}
          className="mb-5 inline-flex items-center gap-1.5 rounded-full border border-line bg-paper-alt px-3 py-1 text-caption font-semibold text-muted transition-colors hover:border-blue/40 hover:text-ink"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          Back to overview slides
        </button>

        <h1 className="font-display text-h1 font-bold text-ink">
          Open your workspace
        </h1>
        <p className="mt-1.5 text-body text-muted">
          Select a saved profile on this device or sign in to continue.
        </p>

        {profiles.length > 0 && (
          <div className="mt-5">
            <p className="mb-2 text-caption font-semibold uppercase tracking-wide text-muted">
              Saved profiles on this device
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {profiles.map((profile) => {
                const active =
                  selectedEmail?.toLowerCase() === profile.email.toLowerCase();
                return (
                  <div
                    key={profile.email}
                    className={cn(
                      'group relative flex items-center gap-2.5 rounded-lg border-[1.5px] p-2.5 transition-colors',
                      active
                        ? 'border-blue bg-blue-wash/70'
                        : 'border-line bg-paper-alt hover:border-blue/45 hover:bg-card',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectProfile(profile)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    >
                      <Avatar name={profile.name} userId={profile.id} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-display text-label font-bold text-ink">
                          {profile.name}
                        </p>
                        <p className="truncate text-[11px] text-muted">
                          {profile.email}
                        </p>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleForgetProfile(profile.email)}
                      aria-label={`Remove ${profile.name} from device profiles`}
                      title="Forget profile"
                      className="rounded p-1 text-muted/70 transition-colors hover:bg-paper hover:text-coral-ink"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {sessionExpired && !dismissedExpired && !formError && (
          <p
            role="status"
            className="mt-5 rounded-md border-[1.5px] border-sunny/45 bg-sunny-wash px-3.5 py-2.5 text-caption font-medium text-amber-ink"
          >
            Your session ended. Sign in again.
          </p>
        )}

        {passwordChanged && (
          <p
            role="status"
            className="mt-5 rounded-md border-[1.5px] border-mint/30 bg-mint-wash px-3.5 py-2.5 text-caption font-medium text-mint-ink"
          >
            Password changed. Sign in with your new password.
          </p>
        )}

        <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4" noValidate>
          <Input
            label="Email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            error={errors.email?.message}
            {...register('email')}
          />

          <div>
            <PasswordField
              label="Password"
              autoComplete="current-password"
              error={errors.password?.message}
              {...register('password')}
            />
            <div className="mt-2 text-right">
              <Link
                href="/forgot-password"
                className="rounded-sm text-caption font-semibold text-blue-ink underline-offset-2 hover:underline"
              >
                Forgot your password?
              </Link>
            </div>
          </div>

          {formError && (
            <p
              role="alert"
              className="rounded-md border-[1.5px] border-coral/30 bg-coral-wash px-3.5 py-2.5 text-caption font-medium text-coral-ink"
            >
              {formError}
            </p>
          )}

          <MagneticWrap className="block w-full" strength={0.18} maxOffset={6}>
            <Button type="submit" size="lg" fullWidth loading={isSubmitting}>
              Sign in to workspace
            </Button>
          </MagneticWrap>
        </form>

        <p className="mt-6 text-center text-caption text-muted">
          New profile?{' '}
          <Link
            href="/signup"
            className="rounded-sm font-semibold text-blue-ink underline-offset-2 hover:underline"
          >
            Create local profile
          </Link>
        </p>
      </Card>
    </FadeInView>
  );
}
