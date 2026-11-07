'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useForm } from 'react-hook-form';

import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input, PasswordField } from '@/components/ui/Input';
import { ApiError } from '@/lib/api/client';
import { authApi } from '@/lib/api/endpoints';
import { useAuthStore } from '@/lib/stores/auth';
import { loginSchema, type LoginValues } from '@/lib/validation/auth';

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const signIn = useAuthStore((s) => s.signIn);
  const [formError, setFormError] = useState<string | null>(null);

  const nextPath = params.get('next');
  const sessionExpired = params.get('expired') === '1';
  const passwordChanged = params.get('reset') === '1';

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    mode: 'onTouched',
  });

  const onSubmit = async (values: LoginValues) => {
    setFormError(null);
    try {
      const token = await authApi.login(values.email, values.password);
      await signIn(token.access_token);
      router.replace(nextPath ?? '/app');
    } catch (error) {
      if (error instanceof ApiError) {
        // An unverified account is NOT a failed login — it's an unfinished
        // signup. Showing "incorrect password" here would be a dead end the
        // user has no way to act on, so route them to the code instead.
        if (error.code === 'EMAIL_NOT_VERIFIED') {
          const email = (error.data.email as string | undefined) ?? values.email;
          router.push(`/verify-email?email=${encodeURIComponent(email)}&pending=1`);
          return;
        }
        // Never reveal WHICH of the two was wrong — that turns the login form
        // into an account-existence oracle.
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

  return (
    <Card className="p-7 sm:p-10">
      <h1 className="font-display text-h1 font-bold text-ink">Log in</h1>
      <p className="mt-1.5 text-body text-muted">
        Welcome back. Your documents are where you left them.
      </p>

      {sessionExpired && (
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

        <Button type="submit" size="lg" fullWidth loading={isSubmitting}>
          Log in
        </Button>
      </form>

      <p className="mt-6 text-center text-caption text-muted">
        New here?{' '}
        <Link
          href="/signup"
          className="rounded-sm font-semibold text-blue-ink underline-offset-2 hover:underline"
        >
          Create an account
        </Link>
      </p>
    </Card>
  );
}
