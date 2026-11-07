'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';

import { Card } from '@/components/ui/Card';
import { OtpInput, type OtpState } from '@/components/ui/OtpInput';
import { ResendTimer } from '@/components/ui/ResendTimer';
import { ApiError } from '@/lib/api/client';
import { authApi } from '@/lib/api/endpoints';
import { useAuthStore } from '@/lib/stores/auth';
import { formatDuration, maskEmail } from '@/lib/utils/format';

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={null}>
      <VerifyEmailForm />
    </Suspense>
  );
}

function VerifyEmailForm() {
  const router = useRouter();
  const params = useSearchParams();
  const signIn = useAuthStore((s) => s.signIn);

  const email = params.get('email') ?? '';
  // Set when we arrived from a blocked login rather than straight from signup.
  const fromBlockedLogin = params.get('pending') === '1';

  const [state, setState] = useState<OtpState>('idle');
  const [message, setMessage] = useState<string>(
    `Enter the 6-digit code we sent to ${maskEmail(email)}`,
  );
  const [resetKey, setResetKey] = useState(0);
  const [cooldown, setCooldown] = useState(60);
  const [restartKey, setRestartKey] = useState(0);
  const [resending, setResending] = useState(false);

  const handleComplete = async (code: string) => {
    setState('verifying');
    setMessage('Checking…');

    try {
      const token = await authApi.verifyEmail(email, code);
      setState('success');
      setMessage('Verified.');
      await signIn(token.access_token);
      // Brief pause so the mint state is actually seen — instant navigation
      // would make a successful verification feel like nothing happened.
      setTimeout(() => router.replace('/app'), 600);
    } catch (error) {
      if (!(error instanceof ApiError)) {
        setState('error');
        setMessage('Something went wrong. Try again.');
        setResetKey((k) => k + 1);
        return;
      }

      // Already verified: this is success from the user's point of view.
      if (error.status === 409) {
        toast.success('That email is already verified. You can log in.');
        router.replace('/login');
        return;
      }

      switch (error.code) {
        case 'OTP_LOCKED': {
          setState('disabled');
          const seconds = error.retryAfter ?? 900;
          setMessage(
            `Too many attempts. Request a new code in ${formatDuration(seconds)}.`,
          );
          // Fold the lockout into the resend timer, so there is exactly one
          // countdown on screen rather than two competing ones.
          setCooldown(seconds);
          setRestartKey((k) => k + 1);
          break;
        }
        case 'OTP_EXPIRED':
          setState('error');
          setMessage('That code expired. Request a new one.');
          setCooldown(0);
          setRestartKey((k) => k + 1);
          break;
        default: {
          setState('error');
          const left = error.attemptsRemaining;
          setMessage(
            left !== null && left > 0
              ? `That code isn’t right. ${left} attempt${left === 1 ? '' : 's'} left.`
              : 'That code isn’t right.',
          );
        }
      }
      setResetKey((k) => k + 1);
    }
  };

  const handleResend = async () => {
    setResending(true);
    try {
      const result = await authApi.resendOtp(email, 'SIGNUP_VERIFY');
      setCooldown(result.resend_available_in);
      setRestartKey((k) => k + 1);
      setState('idle');
      setMessage(`Enter the 6-digit code we sent to ${maskEmail(email)}`);
      setResetKey((k) => k + 1);
      toast.success('New code sent.');
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        const seconds = error.retryAfter ?? 60;
        setCooldown(seconds);
        setRestartKey((k) => k + 1);
        toast.error(`Wait ${formatDuration(seconds)} before asking for another code.`);
      } else {
        toast.error(
          'Couldn’t send the code. Check your connection and try again.',
        );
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
          We need to know which email to verify. Start from signup and we&rsquo;ll
          send you a fresh code.
        </p>
        <Link
          href="/signup"
          className="mt-5 inline-block rounded-sm font-semibold text-blue-ink underline-offset-2 hover:underline"
        >
          Go to signup
        </Link>
      </Card>
    );
  }

  return (
    <Card className="p-7 sm:p-10">
      <h1 className="font-display text-h1 font-bold text-ink">
        Check your email
      </h1>
      <p className="mt-1.5 text-body text-muted">
        {fromBlockedLogin
          ? 'Verify your email to finish setting up your account.'
          : 'We sent you a 6-digit code. It expires in 10 minutes.'}
      </p>

      <div className="mt-7">
        <OtpInput
          // Remounts (and so clears + refocuses) on every failed attempt.
          key={resetKey}
          state={state}
          message={message}
          onComplete={handleComplete}
          label="Email verification code"
        />
      </div>

      <div className="mt-6 flex flex-col items-center gap-3">
        <ResendTimer
          key={restartKey}
          cooldownSeconds={cooldown}
          onResend={handleResend}
          sending={resending}
        />
        {/* The email is permanent once verified (§7.0 Q14), so the correction
            has to be reachable HERE, before it's too late to make it. */}
        <Link
          href={`/signup?email=${encodeURIComponent(email)}`}
          className="rounded-sm text-caption text-muted underline-offset-2 hover:text-ink hover:underline"
        >
          Wrong email? Change it
        </Link>
      </div>
    </Card>
  );
}
