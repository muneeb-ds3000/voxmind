'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { PasswordField } from '@/components/ui/Input';
import { OtpInput, type OtpState } from '@/components/ui/OtpInput';
import { ResendTimer } from '@/components/ui/ResendTimer';
import { ApiError } from '@/lib/api/client';
import { authApi } from '@/lib/api/endpoints';
import { formatDuration, maskEmail } from '@/lib/utils/format';
import {
  resetPasswordSchema,
  type ResetPasswordValues,
} from '@/lib/validation/auth';

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordForm />
    </Suspense>
  );
}

function ResetPasswordForm() {
  const router = useRouter();
  const params = useSearchParams();
  const email = params.get('email') ?? '';

  // The code is captured first, then held while the user picks a password —
  // submitting both together is what the endpoint expects, and it means a
  // mistyped password never costs them their code.
  const [code, setCode] = useState<string | null>(null);
  const [otpState, setOtpState] = useState<OtpState>('idle');
  const [otpMessage, setOtpMessage] = useState(
    `Enter the 6-digit code we sent to ${maskEmail(email)}`,
  );
  const [resetKey, setResetKey] = useState(0);
  const [cooldown, setCooldown] = useState(
    Number(params.get('cooldown') ?? 60) || 60,
  );
  const [restartKey, setRestartKey] = useState(0);
  const [resending, setResending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema),
    mode: 'onTouched',
  });

  const onSubmit = async (values: ResetPasswordValues) => {
    if (!code) return;
    setFormError(null);
    try {
      await authApi.resetPassword(email, code, values.password);
      // Sessions elsewhere stay valid (§7.0 Q12) — an honest limitation of
      // stateless JWT. The copy must not imply we signed anyone out.
      router.replace('/login?reset=1');
    } catch (error) {
      if (error instanceof ApiError && error.code) {
        // The code went bad between steps (expired, or spent). Send them back
        // to the code step rather than silently discarding the password.
        setCode(null);
        setOtpState('error');
        setOtpMessage(
          error.code === 'OTP_EXPIRED'
            ? 'That code expired. Request a new one.'
            : error.message,
        );
        setResetKey((k) => k + 1);
        return;
      }
      setFormError(
        error instanceof ApiError ? error.message : 'Something went wrong. Try again.',
      );
    }
  };

  const handleResend = async () => {
    setResending(true);
    try {
      const result = await authApi.resendOtp(email, 'PASSWORD_RESET');
      setCooldown(result.resend_available_in);
      setRestartKey((k) => k + 1);
      setOtpState('idle');
      setOtpMessage(`Enter the 6-digit code we sent to ${maskEmail(email)}`);
      setResetKey((k) => k + 1);
      toast.success('New code sent.');
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        const seconds = error.retryAfter ?? 60;
        setCooldown(seconds);
        setRestartKey((k) => k + 1);
        toast.error(`Wait ${formatDuration(seconds)} before asking for another code.`);
      } else {
        toast.error('Couldn’t send the code. Check your connection and try again.');
      }
    } finally {
      setResending(false);
    }
  };

  if (!email) {
    return (
      <Card className="p-7 text-center sm:p-10">
        <h1 className="font-display text-h1 font-bold text-ink">
          Which address?
        </h1>
        <p className="mt-2 text-body text-muted">
          Start the reset again and we&rsquo;ll send you a code.
        </p>
        <Link
          href="/forgot-password"
          className="mt-5 inline-block rounded-sm font-semibold text-blue-ink underline-offset-2 hover:underline"
        >
          Reset your password
        </Link>
      </Card>
    );
  }

  return (
    <Card className="p-7 sm:p-10">
      <h1 className="font-display text-h1 font-bold text-ink">
        Set a new password
      </h1>

      {code === null ? (
        <>
          <p className="mt-1.5 text-body text-muted">
            First, enter the code we sent you.
          </p>
          <div className="mt-7">
            <OtpInput
              // Remounts (and so clears + refocuses) on every failed attempt.
              key={resetKey}
              state={otpState}
              message={otpMessage}
              label="Password reset code"
              onComplete={(value) => {
                // Not verified server-side yet: the reset endpoint checks the
                // code and the password together, so an early call would burn
                // an attempt for nothing.
                setCode(value);
                setOtpState('success');
                setOtpMessage('Code entered.');
              }}
            />
          </div>
          <div className="mt-6 flex justify-center">
            <ResendTimer
              key={restartKey}
              cooldownSeconds={cooldown}
              onResend={handleResend}
              sending={resending}
            />
          </div>
        </>
      ) : (
        <>
          <p className="mt-1.5 flex items-center gap-1.5 text-body text-mint-ink">
            <span aria-hidden="true">✓</span> Code entered
          </p>

          <form
            onSubmit={handleSubmit(onSubmit)}
            className="mt-6 space-y-4"
            noValidate
          >
            <PasswordField
              label="New password"
              autoComplete="new-password"
              hint="At least 8 characters."
              error={errors.password?.message}
              {...register('password')}
            />
            <PasswordField
              label="Confirm new password"
              autoComplete="new-password"
              error={errors.confirmPassword?.message}
              {...register('confirmPassword')}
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
              Change password
            </Button>
          </form>
        </>
      )}
    </Card>
  );
}
