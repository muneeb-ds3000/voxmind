'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, Download, KeyRound } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input, PasswordField } from '@/components/ui/Input';
import { ApiError } from '@/lib/api/client';
import { authApi } from '@/lib/api/endpoints';
import { getDesktopBridge } from '@/lib/utils/apiBaseUrl';
import {
  forgotPasswordSchema,
  type ForgotPasswordValues,
} from '@/lib/validation/auth';

function saveRecoveryFile(email: string, key: string): void {
  const text = [
    'VoxMind Offline Recovery Key',
    `Account Email: ${email}`,
    `Recovery Key : ${key}`,
    '',
    'Store this key safely. Your previous recovery key is no longer valid.',
  ].join('\n');
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'voxmind-recovery-key.txt';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function ForgotPasswordPage() {
  const router = useRouter();
  const isDesktop = Boolean(getDesktopBridge()?.isDesktop);
  const authConfig = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: authApi.config,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const otpRequired = authConfig.data ? authConfig.data.otp_enabled : !isDesktop;

  const [formError, setFormError] = useState<string | null>(null);

  // Offline local recovery state
  const [email, setEmail] = useState('');
  const [recoveryKey, setRecoveryKey] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [nextRecoveryKey, setNextRecoveryKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotPasswordValues>({
    resolver: zodResolver(forgotPasswordSchema),
    mode: 'onTouched',
  });

  const onOtpSubmit = async (values: ForgotPasswordValues) => {
    setFormError(null);
    try {
      const result = await authApi.forgotPassword(values.email);
      router.push(
        `/reset-password?email=${encodeURIComponent(values.email)}&cooldown=${result.resend_available_in}`,
      );
    } catch (error) {
      setFormError(
        error instanceof ApiError ? error.message : 'Something went wrong. Try again.',
      );
    }
  };

  const onRecoverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!email.trim() || !recoveryKey.trim()) {
      setFormError('Enter your account email and recovery key.');
      return;
    }
    if (newPassword.length < 8) {
      setFormError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setFormError('Passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      const res = await authApi.resetPasswordWithRecovery(
        email.trim(),
        recoveryKey.trim(),
        newPassword,
      );
      setNextRecoveryKey(res.new_recovery_key);
      toast.success('Password reset cleanly.');
    } catch (err) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : 'Could not verify that email and recovery key.',
      );
    } finally {
      setBusy(false);
    }
  };

  if (!otpRequired) {
    if (nextRecoveryKey) {
      return (
        <Card className="p-7 sm:p-10">
          <h1 className="font-display text-h1 font-bold text-ink">
            Password reset complete
          </h1>
          <p className="mt-1.5 text-body text-muted">
            Your password has been updated locally. Here is your new one-time
            recovery key for future resets:
          </p>

          <div className="mt-5 rounded-xl border-[1.5px] border-line bg-paper-alt p-4 text-center">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
              New Recovery Key
            </p>
            <p className="mt-1.5 font-mono text-h3 font-bold tracking-wider text-ink select-all">
              {nextRecoveryKey}
            </p>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <Button
              type="button"
              variant="secondary"
              leadingIcon={
                copied ? (
                  <Check className="size-4 text-mint-ink" aria-hidden="true" />
                ) : (
                  <Copy className="size-4" aria-hidden="true" />
                )
              }
              onClick={() => {
                void navigator.clipboard?.writeText(nextRecoveryKey);
                setCopied(true);
                toast.success('Recovery key copied.');
              }}
            >
              {copied ? 'Copied' : 'Copy key'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              leadingIcon={<Download className="size-4" aria-hidden="true" />}
              onClick={() => {
                saveRecoveryFile(email.trim(), nextRecoveryKey);
                toast.success('Saved recovery key file.');
              }}
            >
              Download .txt
            </Button>
          </div>

          <Button
            type="button"
            size="lg"
            fullWidth
            className="mt-5"
            onClick={() => router.replace('/login?form=1&reset=1')}
          >
            Sign in with new password
          </Button>
        </Card>
      );
    }

    return (
      <Card className="p-7 sm:p-10">
        <div className="flex items-center gap-2 text-blue-ink">
          <KeyRound className="size-4" aria-hidden="true" />
          <span className="text-caption font-bold uppercase tracking-wide">
            Offline Recovery
          </span>
        </div>
        <h1 className="mt-2 font-display text-h1 font-bold text-ink">
          Reset your password
        </h1>
        <p className="mt-1.5 text-body text-muted">
          Enter your email and the local recovery key saved when creating your
          profile. Everything verifies completely offline.
        </p>

        <form onSubmit={(e) => void onRecoverySubmit(e)} className="mt-6 space-y-4" noValidate>
          <Input
            label="Email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />

          <Input
            label="Recovery key"
            placeholder="VOX-XXXX-XXXX-XXXX-XXXX"
            value={recoveryKey}
            onChange={(e) => setRecoveryKey(e.target.value)}
            className="font-mono uppercase"
          />

          <PasswordField
            label="New password"
            autoComplete="new-password"
            hint="At least 8 characters."
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />

          <PasswordField
            label="Confirm password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
          />

          {formError && (
            <p
              role="alert"
              className="rounded-md border-[1.5px] border-coral/30 bg-coral-wash px-3.5 py-2.5 text-caption font-medium text-coral-ink"
            >
              {formError}
            </p>
          )}

          <Button type="submit" size="lg" fullWidth loading={busy}>
            Reset password
          </Button>
        </form>

        <p className="mt-6 text-center text-caption text-muted">
          <Link
            href="/login?form=1"
            className="rounded-sm font-semibold text-blue-ink underline-offset-2 hover:underline"
          >
            Back to log in
          </Link>
        </p>
      </Card>
    );
  }

  return (
    <Card className="p-7 sm:p-10">
      <h1 className="font-display text-h1 font-bold text-ink">
        Reset your password
      </h1>
      <p className="mt-1.5 text-body text-muted">
        Tell us your email address and we&rsquo;ll send you a code to set a new
        password.
      </p>

      <form onSubmit={handleSubmit(onOtpSubmit)} className="mt-6 space-y-4" noValidate>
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
          href="/login?form=1"
          className="rounded-sm font-semibold text-blue-ink underline-offset-2 hover:underline"
        >
          Back to log in
        </Link>
      </p>
    </Card>
  );
}
