'use client';

/**
 * The three-step change-password panel (brief §7.3C).
 *
 * One panel, no route change: current password → mailed code → new password.
 * Requiring BOTH the password and the code means neither a borrowed session nor
 * an intercepted code is enough on its own.
 *
 * Two rules the flow must honour and this component enforces:
 *  - `Back` re-opens an earlier step WITHOUT re-sending the code, as long as it
 *    hasn't expired — retyping a password you already entered is hostile.
 *  - If the code expires mid-flow, drop to the code step with a resend action;
 *    never silently restart from step 1 and discard the typed passwords.
 */

import { motion, useReducedMotion } from 'motion/react';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { OtpInput, type OtpState } from '@/components/ui/OtpInput';
import { ResendTimer } from '@/components/ui/ResendTimer';
import { Button } from '@/components/ui/Button';
import { PasswordField } from '@/components/ui/Input';
import { ApiError } from '@/lib/api/client';
import { userApi } from '@/lib/api/endpoints';
import { formatDuration } from '@/lib/utils/format';

type Step = 'current' | 'code' | 'new';

export function ChangePasswordPanel() {
  const reduceMotion = useReducedMotion();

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

  // Step 1 → request a code.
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

  // Step 2 → capture the code (not verified until step 3, which submits all
  // three together, so an early check would waste an attempt).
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

  // Step 3 → submit everything.
  const submit = async () => {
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
      toast.success('Password changed. Your other sessions stay signed in.');
      reset();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'OTP_EXPIRED') {
        // Back to the code step — never discard the typed passwords.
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
      {/* Step 1 — collapses to a satisfied line once passed. */}
      {step === 'current' ? (
        <div className="space-y-3">
          <PasswordField
            label="Current password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            error={error}
          />
          <Button
            loading={busy}
            disabled={currentPassword.length === 0}
            onClick={requestCode}
          >
            Send me a code
          </Button>
        </div>
      ) : (
        <SatisfiedLine
          text="Current password confirmed"
          onEdit={() => {
            // Editing the password restarts the flow, since the mailed code was
            // tied to it.
            setStep('current');
            setCode('');
            setOtpState('idle');
          }}
        />
      )}

      {/* Step 2 — the code. */}
      {/* Steps 2 and 3 are a linear progression, not present/absent siblings,
          so each just fades/slides in on a key change. An earlier version wrapped
          them in AnimatePresence mode="wait" with a height:auto↔0 exit under a
          spring easing that overshoots past 1 — that combination deadlocked the
          exit, so onComplete fired but the next step never mounted. Opacity + y
          only, no height, no mode="wait". */}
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
              className="rounded-sm text-caption font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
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
        <StepShell reduceMotion={!!reduceMotion} key="new">
          <SatisfiedLine
            text="Code confirmed"
            onEdit={() => {
              setStep('code');
              setOtpState('idle');
              setOtpMessage('Enter the 6-digit code we sent you.');
              setOtpResetKey((k) => k + 1);
            }}
          />
          <div className="mt-3 space-y-3">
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
            <Button loading={busy} onClick={submit}>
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
