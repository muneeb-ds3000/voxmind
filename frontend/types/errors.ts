/**
 * Machine-readable error codes the backend returns in a structured `detail`.
 *
 * These exist so the UI can branch on identity rather than on prose — copy gets
 * reworded, and a screen that matched on message text would break silently the
 * first time it did. Each maps to a specific state in brief §7.4.
 */
export type ApiErrorCode =
  /** 403 on login: the account exists but its email is unverified. Route to
   *  /verify-email rather than showing a dead "wrong password" error. */
  | 'EMAIL_NOT_VERIFIED'
  /** 400: wrong code. Carries `attempts_remaining`. */
  | 'OTP_INVALID'
  /** 400: the code passed its TTL. Offer a resend, don't count an attempt. */
  | 'OTP_EXPIRED'
  /** 429: attempt limit exhausted. Carries `retry_after` seconds. */
  | 'OTP_LOCKED'
  /** 409 on upload: identical SHA-256 file already exists for this user. */
  | 'DUPLICATE_FILE'
  /** 422 from FastAPI's request validation — synthesized by the client. */
  | 'VALIDATION_ERROR';

/** Narrowing helper so screens don't compare against bare strings. */
export const isOtpCode = (code: ApiErrorCode | null): boolean =>
  code === 'OTP_INVALID' || code === 'OTP_EXPIRED' || code === 'OTP_LOCKED';
