/**
 * Contact form schema (brief §5.4).
 *
 * Bounds match the backend's Pydantic validation exactly, so a message the form
 * accepts is never rejected server-side for a different reason. `website` is the
 * honeypot — hidden in the UI, expected empty; a real browser never fills it.
 */

import { z } from 'zod';

export const contactSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Please enter your name.')
    .max(80, 'That name is too long.'),
  email: z
    .string()
    .min(1, 'Enter your email address.')
    .email('That doesn’t look like an email address.'),
  subject: z.string().trim().max(120, 'Keep the subject under 120 characters.').optional(),
  message: z
    .string()
    .trim()
    .min(10, 'A little more detail, please — at least 10 characters.')
    .max(2000, 'Messages are capped at 2000 characters.'),
  // Honeypot. Hidden field; must stay empty.
  website: z.string().max(0).optional(),
});

export type ContactValues = z.infer<typeof contactSchema>;

/** The message length past which the live counter appears (brief §5.4). */
export const MESSAGE_COUNTER_THRESHOLD = 1600;
export const MESSAGE_MAX = 2000;
