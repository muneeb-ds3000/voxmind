'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, Check, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';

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

function SignupForm() {
  const router = useRouter();
  const params = useSearchParams();
  const signIn = useAuthStore((s) => s.signIn);
  const [formError, setFormError] = useState<string | null>(null);
  const [emailTaken, setEmailTaken] = useState(false);

  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<SignupValues>({
    resolver: zodResolver(signupSchema),
    mode: 'onTouched',
    // Pre-filled when arriving from "Wrong email? Change it" on the OTP screen —
    // the correction has to happen BEFORE verification completes (§7.0 Q14).
    defaultValues: { email: params.get('email') ?? '' },
  });

  // `useWatch` rather than the `watch` returned by `useForm`: that one is a
  // plain function the React Compiler cannot memoize, so it opted the whole
  // component out of compilation. This is the hook form of the same thing.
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

      // Signup issues NO token (§7.0 Q9). When OTP is disabled (desktop mode),
      // immediately sign the newly created local profile straight into /app.
      if (result.otp_required) {
        router.push(`/verify-email?email=${encodeURIComponent(result.email)}`);
      } else {
        const token = await authApi.login(values.email, values.password);
        await signIn(token.access_token);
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
          {/* One satisfied/unsatisfied line, not a scoring meter: the rule IS
              minimum length, and a strength bar would imply rules we don't have. */}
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
