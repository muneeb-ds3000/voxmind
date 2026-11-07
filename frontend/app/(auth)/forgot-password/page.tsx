'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { ApiError } from '@/lib/api/client';
import { authApi } from '@/lib/api/endpoints';
import {
  forgotPasswordSchema,
  type ForgotPasswordValues,
} from '@/lib/validation/auth';

export default function ForgotPasswordPage() {
  const router = useRouter();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotPasswordValues>({
    resolver: zodResolver(forgotPasswordSchema),
    mode: 'onTouched',
  });

  const onSubmit = async (values: ForgotPasswordValues) => {
    setFormError(null);
    try {
      const result = await authApi.forgotPassword(values.email);
      // The endpoint answers 202 identically whether or not the account exists,
      // so we always move on. Saying "no account found" here would let anyone
      // test which addresses are registered.
      router.push(
        `/reset-password?email=${encodeURIComponent(values.email)}&cooldown=${result.resend_available_in}`,
      );
    } catch (error) {
      setFormError(
        error instanceof ApiError
          ? error.message
          : 'Something went wrong. Try again.',
      );
    }
  };

  return (
    <Card className="p-7 sm:p-10">
      <h1 className="font-display text-h1 font-bold text-ink">
        Reset your password
      </h1>
      <p className="mt-1.5 text-body text-muted">
        Tell us your email address and we&rsquo;ll send you a code to set a new
        password.
      </p>

      <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4" noValidate>
        <Input
          label="Email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          error={errors.email?.message}
          {...register('email')}
        />

        {formError && (
          <p
            role="alert"
            className="rounded-md border-[1.5px] border-coral/30 bg-coral-wash px-3.5 py-2.5 text-caption font-medium text-coral-ink"
          >
            {formError}
          </p>
        )}

        <Button type="submit" size="lg" fullWidth loading={isSubmitting}>
          Send code
        </Button>
      </form>

      <p className="mt-6 text-center text-caption text-muted">
        <Link
          href="/login"
          className="rounded-sm font-semibold text-blue-ink underline-offset-2 hover:underline"
        >
          Back to log in
        </Link>
      </p>
    </Card>
  );
}
