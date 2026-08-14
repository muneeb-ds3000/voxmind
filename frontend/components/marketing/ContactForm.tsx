'use client';

/**
 * Working contact form (brief §5.4).
 *
 * Posts to the real POST /api/contact. Validation on blur, then on change once
 * touched. On success the form is replaced by a confirmation; on failure the
 * values are KEPT and an inline error appears above the button — never a bare
 * "Error". The honeypot field is present but visually hidden; a bot that fills
 * it is rejected client-side (and again server-side) with no hint that it was.
 */

import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';

import { Companion } from '@/components/companion/Companion';
import { Button } from '@/components/ui/Button';
import { Input, Textarea } from '@/components/ui/Input';
import { contactApi } from '@/lib/api/endpoints';
import {
  contactSchema,
  MESSAGE_COUNTER_THRESHOLD,
  MESSAGE_MAX,
  type ContactValues,
} from '@/lib/validation/contact';

export function ContactForm() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    control,
    formState: { errors, isSubmitting },
  } = useForm<ContactValues>({
    resolver: zodResolver(contactSchema),
    mode: 'onTouched',
    defaultValues: { name: '', email: '', subject: '', message: '', website: '' },
  });

  // `useWatch` rather than the `watch` returned by `useForm`: that one is a
  // plain function the React Compiler cannot memoize, so it opted the whole
  // component out of compilation. This is the hook form of the same thing.
  const message = useWatch({ control, name: 'message' }) ?? '';

  const onSubmit = async (values: ContactValues) => {
    setFormError(null);
    // Honeypot tripped: pretend success, send nothing.
    if (values.website) {
      setSentTo(values.email);
      return;
    }
    try {
      await contactApi.send({
        name: values.name,
        email: values.email,
        subject: values.subject || null,
        message: values.message,
      });
      setSentTo(values.email);
      reset();
    } catch {
      // Keep every field; say what to do.
      setFormError("Couldn't send your message. Check your connection and try again.");
    }
  };

  if (sentTo) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-xl border-[1.5px] border-line bg-card px-6 py-14 text-center">
        <Companion mood="happy" size="md" />
        <div>
          <h2 className="font-display text-h2 font-bold text-ink">Message sent</h2>
          <p className="mt-1 text-body text-muted">
            We&rsquo;ll get back to you at {sentTo}.
          </p>
        </div>
        <Button variant="secondary" onClick={() => setSentTo(null)}>
          Send another
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
      <Input
        label="Name"
        autoComplete="name"
        error={errors.name?.message}
        {...register('name')}
      />
      <Input
        label="Email"
        type="email"
        autoComplete="email"
        error={errors.email?.message}
        {...register('email')}
      />
      <Input
        label="Subject (optional)"
        error={errors.subject?.message}
        {...register('subject')}
      />

      <div>
        <Textarea
          label="Message"
          rows={6}
          error={errors.message?.message}
          {...register('message')}
        />
        {message.length > MESSAGE_COUNTER_THRESHOLD && (
          <p
            className="mt-1 text-right text-caption text-muted tabular"
            aria-live="polite"
          >
            {message.length} / {MESSAGE_MAX}
          </p>
        )}
      </div>

      {/* Honeypot: off-screen, not tab-reachable, never announced. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label htmlFor="website">Leave this empty</label>
        <input id="website" type="text" tabIndex={-1} autoComplete="off" {...register('website')} />
      </div>

      {formError && (
        <p
          role="alert"
          className="rounded-md border-[1.5px] border-coral/30 bg-coral-wash px-3.5 py-2.5 text-caption font-medium text-coral-ink"
        >
          {formError}
        </p>
      )}

      <Button type="submit" size="lg" loading={isSubmitting} fullWidth>
        {isSubmitting ? 'Sending…' : 'Send message'}
      </Button>
    </form>
  );
}
