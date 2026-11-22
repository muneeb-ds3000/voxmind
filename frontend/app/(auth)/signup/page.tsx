'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, Check, Copy, Download, ShieldCheck, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input, PasswordField } from '@/components/ui/Input';
import { ApiError } from '@/lib/api/client';
import { authApi } from '@/lib/api/endpoints';
import { useAuthStore } from '@/lib/stores/auth';
import { cn } from '@/lib/utils/cn';
import { signupSchema, type SignupValues } from '@/lib/validation/auth';

export default function SignupPage() {
  return (
    <Suspense fallback={null}>
      <SignupForm />
    </Suspense>
  );
}

function downloadRecoveryKeyFile(email: string, recoveryKey: string): void {
  const body = [
    'VoxMind Offline Recovery Key',
    `Account Email: ${email}`,
    `Recovery Key : ${recoveryKey}`,
    '',
    'Keep this key in a safe place on this computer or print/back it up.',
    'Use it on Forgot Password to reset your password completely offline.',
  ].join('\n');
  const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `voxmind-recovery-key.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function SignupForm() {
  const router = useRouter();
  const params = useSearchParams();
  const signIn = useAuthStore((s) => s.signIn);
  const [formError, setFormError] = useState<string | null>(null);
  const [emailTaken, setEmailTaken] = useState(false);
  const [recoveryInfo, setRecoveryInfo] = useState<{
    email: string;
    key: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<SignupValues>({
    resolver: zodResolver(signupSchema),
    mode: 'onTouched',
    defaultValues: { email: params.get('email') ?? '' },
  });

  const password = useWatch({ control, name: 'password' }) ?? '';

  const onSubmit = async (values: SignupValues) => {
    setFormError(null);
    setEmailTaken(false);
    try {
      const result = await authApi.signup({
        name: values.name,
        email: values.email,
        password: values.password,
      });

      if (result.otp_required) {
        router.push(`/verify-email?email=${encodeURIComponent(result.email)}`);
      } else {
        const token = await authApi.login(values.email, values.password);
        await signIn(token.access_token);
        if (result.recovery_key) {
          setRecoveryInfo({ email: result.email, key: result.recovery_key });
          return;
        }
        router.replace('/app');
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setEmailTaken(true);
        return;
      }
      setFormError(
        error instanceof ApiError ? error.message : 'Something went wrong. Try again.',
      );
    }
  };

  if (recoveryInfo) {
    return (
      <Card className="mx-auto w-full max-w-[480px] p-7 sm:p-10">
        <div className="flex items-center gap-2 text-mint-ink">
          <ShieldCheck className="size-5 shrink-0" aria-hidden="true" />
          <span className="text-caption font-bold uppercase tracking-wide">
            Profile Created
          </span>
        </div>
        <h1 className="mt-2 font-display text-h1 font-bold text-ink">
          Save your local recovery key
        </h1>
        <p className="mt-1.5 text-body text-muted">
          VoxMind works 100% offline. If you ever forget your password, this key
          is the only way to reset it without losing local access. We store only
          a cryptographic hash, so it cannot be shown again.
        </p>

        <div className="mt-5 rounded-xl border-[1.5px] border-line bg-paper-alt p-4 text-center">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
            Offline Recovery Key
          </p>
          <p className="mt-1.5 font-mono text-h3 font-bold tracking-wider text-ink select-all">
            {recoveryInfo.key}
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
              void navigator.clipboard?.writeText(recoveryInfo.key);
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
              downloadRecoveryKeyFile(recoveryInfo.email, recoveryInfo.key);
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
          onClick={() => router.replace('/app')}
        >
          I saved my key — continue
        </Button>
      </Card>
    );
  }

  return (
    <Card className="mx-auto w-full max-w-[480px] p-7 sm:p-10">
      <Link
        href="/login?slide=2"
        className="mb-5 inline-flex items-center gap-1.5 rounded-full border border-line bg-paper-alt px-3 py-1 text-caption font-semibold text-muted transition-colors hover:border-blue/40 hover:text-ink"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to overview slides
      </Link>

      <h1 className="font-display text-h1 font-bold text-ink">Create your profile</h1>
      <p className="mt-1.5 text-body text-muted">
        Create a local workspace profile on this computer.
      </p>

      <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4" noValidate>
        <Input
          label="Name"
          autoComplete="name"
          placeholder="Your name"
          error={errors.name?.message}
          {...register('name')}
        />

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
            autoComplete="new-password"
            error={errors.password?.message}
            {...register('password')}
          />
          <p
            className={cn(
              'mt-2 flex items-center gap-1.5 text-caption font-medium',
              password.length >= 8 ? 'text-mint-ink' : 'text-muted',
            )}
          >
            {password.length >= 8 ? (
              <Check className="size-3.5" aria-hidden="true" />
            ) : (
              <X className="size-3.5" aria-hidden="true" />
            )}
            At least 8 characters
          </p>
        </div>

        <PasswordField
          label="Confirm password"
          autoComplete="new-password"
          error={errors.confirmPassword?.message}
          {...register('confirmPassword')}
        />

        {emailTaken && (
          <p
            role="alert"
            className="rounded-md border-[1.5px] border-coral/30 bg-coral-wash px-3.5 py-2.5 text-caption font-medium text-coral-ink"
          >
            An account with this email already exists.{' '}
            <Link href="/login?form=1" className="font-bold underline underline-offset-2">
              Log in instead
            </Link>
          </p>
        )}

        {formError && (
          <p
            role="alert"
            className="rounded-md border-[1.5px] border-coral/30 bg-coral-wash px-3.5 py-2.5 text-caption font-medium text-coral-ink"
          >
            {formError}
          </p>
        )}

        <Button type="submit" size="lg" fullWidth loading={isSubmitting}>
          Create account
        </Button>
      </form>

      <p className="mt-6 text-center text-caption text-muted">
        Already have an account?{' '}
        <Link
          href="/login?form=1"
          className="rounded-sm font-semibold text-blue-ink underline-offset-2 hover:underline"
        >
          Log in
        </Link>
      </p>
    </Card>
  );
}
