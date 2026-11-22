'use client';

/**
 * Password update panel:
 *  - Local desktop mode (`!otp_enabled`): direct 1-step form (Current -> New -> Confirm)
 *    that immediately refreshes the local session after revoking previous tokens.
 *  - Online OTP mode (`otp_enabled`): 3-step verification flow (Current -> Code -> New).
 */

import { useQuery } from '@tanstack/react-query';
import { motion, useReducedMotion } from 'motion/react';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { PasswordField } from '@/components/ui/Input';
import { OtpInput, type OtpState } from '@/components/ui/OtpInput';
import { ResendTimer } from '@/components/ui/ResendTimer';
import { ApiError } from '@/lib/api/client';
import { authApi, userApi } from '@/lib/api/endpoints';
import { useAuthStore } from '@/lib/stores/auth';
import { getDesktopBridge } from '@/lib/utils/apiBaseUrl';
import { formatDuration } from '@/lib/utils/format';

type Step = 'current' | 'code' | 'new';

export function ChangePasswordPanel() {
  const reduceMotion = useReducedMotion();
  const user = useAuthStore((s) => s.user);
  const signIn = useAuthStore((s) => s.signIn);
  const isDesktop = Boolean(getDesktopBridge()?.isDesktop);

  const authConfig = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: authApi.config,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const otpRequired = authConfig.data ? authConfig.data.otp_enabled : !isDesktop;

  const [step, setStep] = useState<Step>('current');
  const [currentPassword, setCurrentPassword] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [otpState, setOtpState] = useState<OtpState>('idle');
  const [otpMessage, setOtpMessage] = useState('Enter the 6-digit code we sent you.');
  const [otpResetKey, setOtpResetKey] = useState(0);
  const [cooldown, setCooldown] = useState(60);
  const [resendKey, setResendKey] = useState(0);

  const reset = () => {
    setStep('current');
    setCurrentPassword('');
    setCode('');
    setNewPassword('');
    setConfirmPassword('');
    setError(null);
    setOtpState('idle');
  };

  // Direct offline password change when OTP is disabled.
  const submitDirect = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!currentPassword) {
      setError('Enter your current password.');
      return;
    }
    if (newPassword.length < 8) {
      setError('Use at least 8 characters for the new password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Those new passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await userApi.changePassword(currentPassword, undefined, newPassword);
      if (user?.email) {
        const refreshed = await authApi.login(user.email, newPassword);
        await signIn(refreshed.access_token);
      }
      toast.success('Password updated locally. Previous sessions were revoked.');
      reset();
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 400
          ? 'Current password is incorrect.'
          : err instanceof ApiError
            ? err.message
            : 'Couldn’t change your password right now.',
      );
    } finally {
      setBusy(false);
    }
  };

  if (!otpRequired) {
    return (
      <form onSubmit={(e) => void submitDirect(e)} className="space-y-4">
        <PasswordField
          label="Current password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
        />
        <PasswordField
          label="New password"
          autoComplete="new-password"
          hint="At least 8 characters."
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
        />
        <PasswordField
          label="Confirm new password"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          error={error}
        />
        <Button type="submit" loading={busy}>
          Change password
        </Button>
      </form>
    );
  }

  // Step 1 -> request an OTP code when OTP mode is enabled.
  const requestCode = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await userApi.requestPasswordChange(currentPassword);
      setCooldown(res.resend_available_in);
      setResendKey((k) => k + 1);
      setOtpState('idle');
      setOtpMessage('Enter the 6-digit code we sent you.');
      setStep('code');
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 400
          ? 'That password isn’t right.'
          : err instanceof ApiError
            ? err.message
            : 'Something went wrong. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  const onCodeComplete = (value: string) => {
    setCode(value);
    setOtpState('success');
    setOtpMessage('Code entered.');
    setStep('new');
  };

  const resendCode = async () => {
    try {
      const res = await userApi.requestPasswordChange(currentPassword);
      setCooldown(res.resend_available_in);
      setResendKey((k) => k + 1);
      setOtpState('idle');
      setOtpMessage('Enter the 6-digit code we sent you.');
      setOtpResetKey((k) => k + 1);
      toast.success('New code sent.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setCooldown(err.retryAfter ?? 60);
        setResendKey((k) => k + 1);
      }
      toast.error('Couldn’t send a new code. Try again in a moment.');
    }
  };

  const submitOtp = async () => {
    setError(null);
    if (newPassword.length < 8) {
      setError('Use at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Those passwords don’t match.');
      return;
    }
    setBusy(true);
    try {
      await userApi.changePassword(currentPassword, code, newPassword);
      if (user?.email) {
        const refreshed = await authApi.login(user.email, newPassword);
        await signIn(refreshed.access_token);
      }
      toast.success('Password updated. Previous sessions were revoked.');
      reset();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'OTP_EXPIRED') {
        setStep('code');
        setCode('');
        setOtpState('error');
        setOtpMessage('That code expired. Send a new one.');
        setOtpResetKey((k) => k + 1);
        setCooldown(0);
        setResendKey((k) => k + 1);
      } else if (err instanceof ApiError && err.code === 'OTP_INVALID') {
        setStep('code');
        setCode('');
        setOtpState('error');
        const left = err.attemptsRemaining;
        setOtpMessage(
          left != null && left > 0
            ? `That code isn’t right. ${left} attempt${left === 1 ? '' : 's'} left.`
            : 'That code isn’t right.',
        );
        setOtpResetKey((k) => k + 1);
      } else if (err instanceof ApiError && err.code === 'OTP_LOCKED') {
        setStep('code');
        setCode('');
        setOtpState('disabled');
        setOtpMessage(
          `Too many attempts. Request a new code in ${formatDuration(err.retryAfter ?? 900)}.`,
        );
        setCooldown(err.retryAfter ?? 900);
        setResendKey((k) => k + 1);
      } else {
        setError(
          err instanceof ApiError && err.status === 400
            ? 'That password isn’t right.'
            : 'Something went wrong. Try again.',
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {step === 'current' ? (
        <div className="space-y-4">
          <PasswordField
            label="Current password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            error={error}
          />
          <Button
            loading={busy}
            disabled={!currentPassword}
            onClick={() => void requestCode()}
          >
            Continue
          </Button>
        </div>
      ) : (
        <SatisfiedLine
          text="Current password confirmed"
          onEdit={() => {
            setStep('current');
            setCode('');
            setOtpState('idle');
          }}
        />
      )}

      {step === 'code' && (
        <StepShell reduceMotion={!!reduceMotion} key="code">
          <p className="text-body text-muted">
            We sent a code to your email to confirm this change.
          </p>
          <div className="mt-4">
            <OtpInput
              key={otpResetKey}
              state={otpState}
              message={otpMessage}
              onComplete={onCodeComplete}
              label="Password change code"
            />
          </div>
          <div className="mt-4 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setStep('current')}
              className="rounded-sm text-caption font-semibold text-muted hover:text-ink"
            >
              Back
            </button>
            <ResendTimer
              key={resendKey}
              cooldownSeconds={cooldown}
              onResend={resendCode}
            />
          </div>
        </StepShell>
      )}

      {step === 'new' && (
        <SatisfiedLine
          text="Code verified"
          onEdit={() => {
            setStep('code');
            setOtpState('idle');
            setOtpMessage('Enter the 6-digit code we sent you.');
            setOtpResetKey((k) => k + 1);
          }}
        />
      )}

      {step === 'new' && (
        <StepShell reduceMotion={!!reduceMotion} key="new">
          <div className="space-y-4 pt-1">
            <PasswordField
              label="New password"
              autoComplete="new-password"
              hint="At least 8 characters."
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <PasswordField
              label="Confirm new password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              error={error}
            />
            <Button loading={busy} onClick={() => void submitOtp()}>
              Change password
            </Button>
          </div>
        </StepShell>
      )}
    </div>
  );
}

function SatisfiedLine({ text, onEdit }: { text: string; onEdit: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-md bg-mint-wash px-3.5 py-2.5">
      <Check className="size-4 text-mint-ink" aria-hidden="true" />
      <span className="flex-1 text-caption font-semibold text-mint-ink">{text}</span>
      <button
        type="button"
        onClick={onEdit}
        className="rounded-sm text-caption font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
      >
        Change
      </button>
    </div>
  );
}

function StepShell({
  reduceMotion,
  children,
}: {
  reduceMotion: boolean;
  children: React.ReactNode;
}) {
  return (
    <motion.div
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduceMotion ? 0.12 : 0.24, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  );
}
