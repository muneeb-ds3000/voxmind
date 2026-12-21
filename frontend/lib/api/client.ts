/**
 * The single fetch wrapper every API call goes through (brief §13.6).
 *
 * Responsibilities, all centralized here so no screen re-implements them:
 *   - attaches `Authorization: Bearer <token>`
 *   - normalizes every error into one `ApiError` shape
 *   - owns the 401 -> logout path
 *
 * The backend returns TWO different `detail` shapes and both must work:
 *   - a plain string   -> `{"detail": "An account with this email already exists."}`
 *   - a structured obj -> `{"detail": {"code": "OTP_INVALID", "message": …,
 *                                      "attempts_remaining": 3}}`
 * The OTP and login flows depend on the structured `code` to decide where to
 * route, so parsing prose is not an option.
 */

import {
  resolveApiBaseUrl,
  type VoxMindDesktopBridge,
} from '../utils/apiBaseUrl';
import type { ApiErrorCode } from '../../types/errors';

export function getApiBaseUrl(): string {
  const desktopBridge =
    typeof window !== 'undefined'
      ? (window as Window & { voxmindDesktop?: VoxMindDesktopBridge }).voxmindDesktop
      : undefined;
  return resolveApiBaseUrl(desktopBridge, process.env.NEXT_PUBLIC_API_BASE_URL);
}

export const TOKEN_STORAGE_KEY = 'voxmind.token';
/**
 * Mirrored to a cookie ONLY so Next.js proxy (middleware) can redirect without
 * a flash of app shell — it runs on the server and cannot read localStorage.
 * This is a routing hint, never an auth mechanism: the real enforcement is the
 * backend, which checks the bearer token on every request (brief §3.2).
 */
export const TOKEN_COOKIE_NAME = 'voxmind_auth';

/* ==========================================================================
   Error shape
   ========================================================================== */

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode | null;
  /** Extra fields the structured errors carry, e.g. attempts_remaining. */
  readonly data: Record<string, unknown>;
  /** True when the request never reached the server (offline, backend down). */
  readonly isNetworkError: boolean;

  constructor(init: {
    status: number;
    message: string;
    code?: ApiErrorCode | null;
    data?: Record<string, unknown>;
    isNetworkError?: boolean;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code ?? null;
    this.data = init.data ?? {};
    this.isNetworkError = init.isNetworkError ?? false;
  }

  /** Retry-After, in seconds, when the server sent one. */
  get retryAfter(): number | null {
    const value = this.data.retry_after;
    return typeof value === 'number' ? value : null;
  }

  get attemptsRemaining(): number | null {
    const value = this.data.attempts_remaining;
    return typeof value === 'number' ? value : null;
  }
}

/** A network failure reads differently from a server error, and must (§14). */
const NETWORK_MESSAGE =
  "Couldn't reach VoxMind. Check that the app is running and try again.";

/* ==========================================================================
   Token storage
   ========================================================================== */

const tokenClearListeners = new Set<() => void>();

export const tokenStore = {
  get(): string | null {
    if (typeof window === 'undefined') return null;
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  },

  set(token: string): void {
    if (typeof window === 'undefined') return;
    unauthorizedTriggered = false;
    window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    // 7-day persistent cookie matching ACCESS_TOKEN_EXPIRE_MINUTES=10080 so
    // desktop relaunches open directly into the active workspace.
    document.cookie = `${TOKEN_COOKIE_NAME}=1; path=/; Max-Age=604800; SameSite=Lax`;
  },

  clear(): void {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    document.cookie = `${TOKEN_COOKIE_NAME}=; path=/; Max-Age=0; SameSite=Lax`;
    for (const listener of tokenClearListeners) {
      listener();
    }
  },

  onClear(listener: () => void): () => void {
    tokenClearListeners.add(listener);
    return () => {
      tokenClearListeners.delete(listener);
    };
  },
};

/* ==========================================================================
   401 handling
   ========================================================================== */

type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler | null = null;
let unauthorizedTriggered = false;

/**
 * Registered once by the auth provider. Kept as a hook rather than a direct
 * `router.push` so this module stays free of React and Next imports — it is
 * used from plain functions and from the audio blob loader alike.
 */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  onUnauthorized = handler;
  unauthorizedTriggered = false;
}

function triggerUnauthorized(): void {
  if (unauthorizedTriggered) return;
  unauthorizedTriggered = true;
  tokenStore.clear();
  onUnauthorized?.();
}

/* ==========================================================================
   Request
   ========================================================================== */

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  /** Serialized as JSON unless `formBody`/`rawBody` is used. */
  body?: unknown;
  /** Form-encoded body — the OAuth2 login endpoint requires this, not JSON. */
  formBody?: Record<string, string>;
  /** Skip the Authorization header (public endpoints: signup, contact, OTP). */
  skipAuth?: boolean;
  /** Don't trigger the global logout on a 401. Used by the session probe. */
  skipUnauthorizedHandler?: boolean;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, formBody, skipAuth, skipUnauthorizedHandler, ...init } = options;

  const headers = new Headers(init.headers);
  if (!skipAuth) {
    const token = tokenStore.get();
    if (token) headers.set('Authorization', `Bearer ${token}`);
  }

  let payload: BodyInit | undefined;
  if (formBody) {
    headers.set('Content-Type', 'application/x-www-form-urlencoded');
    payload = new URLSearchParams(formBody).toString();
  } else if (body instanceof FormData) {
    // Deliberately NO Content-Type: the browser has to set it itself so it can
    // append the multipart boundary. Setting it here produces a body the server
    // cannot parse.
    payload = body;
  } else if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    payload = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(`${getApiBaseUrl()}${path}`, { ...init, headers, body: payload });
  } catch {
    // fetch only rejects on a genuine transport failure, so this is always
    // "couldn't reach the server" — never a 4xx/5xx.
    throw new ApiError({ status: 0, message: NETWORK_MESSAGE, isNetworkError: true });
  }

  if (response.status === 401 && !skipUnauthorizedHandler) {
    triggerUnauthorized();
  }

  if (!response.ok) {
    throw await toApiError(response);
  }

  if (response.status === 204) return undefined as T;

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) return undefined as T;
  return (await response.json()) as T;
}

/** Turn any non-2xx response into an ApiError, whichever detail shape it used. */
async function toApiError(response: Response): Promise<ApiError> {
  const retryAfterHeader = response.headers.get('retry-after');
  const fallbackData: Record<string, unknown> = {};
  if (retryAfterHeader) {
    const parsed = Number.parseInt(retryAfterHeader, 10);
    if (!Number.isNaN(parsed)) fallbackData.retry_after = parsed;
  }

  let detail: unknown;
  try {
    const parsed = (await response.json()) as { detail?: unknown };
    detail = parsed?.detail;
  } catch {
    detail = undefined;
  }

  // Structured: {"detail": {"code": …, "message": …, …extras}}
  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const obj = detail as Record<string, unknown>;
    const message =
      typeof obj.message === 'string' ? obj.message : defaultMessage(response.status);
    return new ApiError({
      status: response.status,
      message,
      code: typeof obj.code === 'string' ? (obj.code as ApiErrorCode) : null,
      data: { ...fallbackData, ...obj },
    });
  }

  // FastAPI validation errors: {"detail": [{loc, msg, type}, …]}
  if (Array.isArray(detail)) {
    const first = detail[0] as { msg?: string } | undefined;
    return new ApiError({
      status: response.status,
      message: first?.msg ?? defaultMessage(response.status),
      code: 'VALIDATION_ERROR',
      data: { ...fallbackData, errors: detail },
    });
  }

  // Plain string, or nothing at all.
  return new ApiError({
    status: response.status,
    message: typeof detail === 'string' ? detail : defaultMessage(response.status),
    data: fallbackData,
  });
}

/**
 * Last-resort copy. Every message a user sees is a sentence, never a status
 * code (§14) — a bare "Error 500" tells them nothing they can act on.
 */
function defaultMessage(status: number): string {
  if (status === 401) return 'Your session ended. Sign in again.';
  if (status === 403) return "You don't have access to that.";
  if (status === 404) return "We couldn't find that.";
  if (status === 409) return "Something's already running on this file.";
  if (status === 413) return 'That file is too large.';
  if (status === 415) return "VoxMind can't read that kind of file.";
  if (status === 429) return 'Too many attempts. Try again in a moment.';
  if (status >= 500) return 'Something went wrong on our end. Try again.';
  return 'Something went wrong. Try again.';
}

/* ==========================================================================
   Public surface
   ========================================================================== */

export const api = {
  get: <T>(path: string, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'GET' }),

  post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'POST', body }),

  patch: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'PATCH', body }),

  /** Idempotent replace. Accepts FormData (avatar upload) as well as JSON. */
  put: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'PUT', body }),

  delete: <T>(path: string, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'DELETE' }),

  /** Form-encoded POST — only the OAuth2 login endpoint needs this. */
  postForm: <T>(path: string, formBody: Record<string, string>, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'POST', formBody }),

  /**
   * Multipart upload with progress. `fetch` cannot report upload progress, so
   * this drops to XHR — the drop zone's progress bar is a real percentage of
   * bytes sent, which is honest, unlike the processing bars that follow it
   * (those are indeterminate because the backend reports no progress).
   */
  upload<T>(
    path: string,
    file: File,
    handlers: {
      onProgress?: (percent: number) => void;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const form = new FormData();
      form.append('file', file);

      xhr.open('POST', `${getApiBaseUrl()}${path}`);
      const token = tokenStore.get();
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && handlers.onProgress) {
          handlers.onProgress(Math.round((event.loaded / event.total) * 100));
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(xhr.responseText ? (JSON.parse(xhr.responseText) as T) : (undefined as T));
          return;
        }
        if (xhr.status === 401) {
          triggerUnauthorized();
        }
        let message = defaultMessage(xhr.status);
        let code: ApiErrorCode | null = null;
        let data: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(xhr.responseText) as { detail?: unknown };
          if (typeof parsed.detail === 'string') {
            message = parsed.detail;
          } else if (
            parsed.detail &&
            typeof parsed.detail === 'object' &&
            !Array.isArray(parsed.detail)
          ) {
            const obj = parsed.detail as Record<string, unknown>;
            if (typeof obj.message === 'string') message = obj.message;
            if (typeof obj.code === 'string') code = obj.code as ApiErrorCode;
            data = obj;
          }
        } catch {
          /* keep the default sentence */
        }
        reject(new ApiError({ status: xhr.status, message, code, data }));
      };

      xhr.onerror = () =>
        reject(
          new ApiError({ status: 0, message: NETWORK_MESSAGE, isNetworkError: true }),
        );
      xhr.onabort = () =>
        reject(new ApiError({ status: 0, message: 'Upload cancelled.' }));

      handlers.signal?.addEventListener('abort', () => xhr.abort());
      xhr.send(form);
    });
  },

  /**
   * Fetch a protected binary as an object URL.
   *
   * A raw `<audio src>` cannot send a bearer token, so audio must be pulled as
   * a blob with the Authorization header and wrapped in an object URL
   * (Impl. Ref. §12.4). Callers own the URL and must revokeObjectURL it.
   */
  /**
   * Follow a newline-delimited-JSON stream, calling `onLine` per object.
   *
   * `fetch` rather than `EventSource`, because EventSource cannot send an
   * Authorization header and every endpoint here is bearer-authenticated — the
   * same constraint that makes audio a blob fetch.
   *
   * Aborting is the caller's job via `signal`; abandoning a read leaves the
   * connection open. The generation itself is unaffected either way — the
   * stream is an observer, and the result is written to the database
   * regardless of whether anyone is watching.
   */
  async streamNdjson(
    path: string,
    onLine: (value: Record<string, unknown>) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const headers = new Headers();
    const token = tokenStore.get();
    if (token) headers.set('Authorization', `Bearer ${token}`);

    const response = await fetch(`${getApiBaseUrl()}${path}`, { headers, signal });
    if (response.status === 401) {
      triggerUnauthorized();
    }
    if (!response.ok || !response.body) throw await toApiError(response);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // A chunk can split a line, so only whole lines are parsed and the
      // remainder is carried forward.
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          onLine(JSON.parse(line));
        } catch {
          // A malformed line is not worth killing the stream over.
        }
      }
    }
  },

  async blobUrl(path: string): Promise<string> {
    return this.requestBlobUrl(path);
  },

  async postBlobUrl(path: string, body?: unknown): Promise<string> {
    return this.requestBlobUrl(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  },

  async requestBlobUrl(path: string, init: RequestInit = {}): Promise<string> {
    const headers = new Headers(init.headers);
    const token = tokenStore.get();
    if (token) headers.set('Authorization', `Bearer ${token}`);

    let response: Response;
    try {
      response = await fetch(`${getApiBaseUrl()}${path}`, { ...init, headers });
    } catch {
      throw new ApiError({ status: 0, message: NETWORK_MESSAGE, isNetworkError: true });
    }
    if (response.status === 401) {
      triggerUnauthorized();
    }
    if (!response.ok) throw await toApiError(response);
    return URL.createObjectURL(await response.blob());
  },

  /** Absolute URL for a path — used where a full URL is genuinely needed. */
  url: (path: string) => `${getApiBaseUrl()}${path}`,
};
