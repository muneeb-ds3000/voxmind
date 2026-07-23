/**
 * Form schemas shared by the auth screens.
 *
 * The password rule is MINIMUM LENGTH ONLY — 8 characters, no forced
 * complexity (Impl. Ref. §5.2, current best practice). It matches the backend
 * exactly, so the client never accepts something the server will reject, or
 * vice versa.
 */

import { z } from 'zod';

const email = z
  .string()
  .min(1, 'Enter your email address.')
  .email('That doesn’t look like an email address.');

const password = z.string().min(8, 'Use at least 8 characters.');

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Enter your password.'),
});

export const signupSchema = z
  .object({
    name: z
      .string()
      .min(1, 'Enter your name.')
      .max(255, 'That name is too long.'),
    email,
    password,
    confirmPassword: z.string().min(1, 'Confirm your password.'),
  })
  .refine((values) => values.password === values.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Those passwords don’t match.',
  });

export const forgotPasswordSchema = z.object({ email });

export const resetPasswordSchema = z
  .object({
    password,
    confirmPassword: z.string().min(1, 'Confirm your password.'),
  })
  .refine((values) => values.password === values.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Those passwords don’t match.',
  });

export type LoginValues = z.infer<typeof loginSchema>;
export type SignupValues = z.infer<typeof signupSchema>;
export type ForgotPasswordValues = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordValues = z.infer<typeof resetPasswordSchema>;
