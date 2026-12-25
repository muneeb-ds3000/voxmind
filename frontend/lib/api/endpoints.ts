export interface SummarizeOptions {
  profile?: 'structured_clean' | 'executive_tldr' | 'comprehensive_notes' | 'action_takeaways' | 'qa_concepts';
  detail_level?: 'concise' | 'balanced' | 'detailed' | 'complete';
  format_style?: 'hybrid' | 'bullets' | 'paragraphs';
}

export interface ExplainOptions {
  profile?: 'intuitive_analogies' | 'step_by_step' | 'technical_deep_dive' | 'business_impact';
  complexity?: 'beginner' | 'intermediate' | 'advanced';
  page_start?: number;
  page_end?: number;
  section_headings?: string[];
}

/**
 * Every backend endpoint, typed, in one place.
 *
 * Screens call these functions — they never build a URL or pick an HTTP verb.
 * That keeps path changes to one file and means the request shape is checked
 * against `types/api.ts` at the only point where a mistake is possible.
 */

import { api, getApiBaseUrl, type RequestOptions } from '@/lib/api/client';
import { mediaTokenStore } from '@/lib/api/mediaToken';
import { buildPodcastAudioUrl } from '@/lib/utils/apiBaseUrl';
import { trackSyncJob } from '../stores/unsavedGuard';
import type {
  AudioInfo,
  AudioJobResponse,
  AudioLiveStatus,
  AudioTimingsResponse,
  AuthConfigResponse,
  CacheClearResponse,
  CacheStatsResponse,
  CodeStudyResponse,
  CollectionChatResponse,
  CollectionCreate,
  CollectionUpdate,
  ContactCreate,
  DocumentCollection,
  DownloadProgress,
  EmbeddedImagesListResponse,
  FileDetail,
  FileRead,
  FileStatus,
  FastModeStatus,
  TtsAccelStatus,
  HistoryDetail,
  HistoryList,
  MediaToken,
  OtpPurpose,
  OtpStatusResponse,
  OutputMode,
  ProcessingStatus,
  PronunciationLexiconResponse,
  PronunciationPreviewResponse,
  PronunciationRule,
  RecoveryKeyResponse,
  RecoveryResetPasswordResponse,
  RefinableMode,
  RefinementThread,
  RewriteSelectionRequest,
  RewriteSelectionResponse,
  SelectTierResponse,
  SetupOverview,
  SignupResponse,
  StudyNote,
  StudyNoteCreate,
  StudyNotesExportRequest,
  StudyNotesListResponse,
  StudyNoteUpdate,
  StudyPackProgress,
  StudyPackProgressUpdate,
  Tier,
  TierInfo,
  Token,
  TranscribeResponse,
  UserRead,
  VoiceOption,
} from '@/types/api';

/** Public endpoints must not send a stale bearer token or trigger global session-ended logout on 401. */
const PUBLIC: RequestOptions = { skipAuth: true, skipUnauthorizedHandler: true };

/* ==========================================================================
   Auth
   ========================================================================== */

export const authApi = {
  /** Auth capabilities (OTP vs 100% local recovery key mode). */
  config: () => api.get<AuthConfigResponse>('/api/auth/config', PUBLIC),

  /** 202, NO token. Route on `otp_required`: true -> /verify-email, false -> /login. */
  signup: (data: { name: string; email: string; password: string }) =>
    api.post<SignupResponse>('/api/auth/signup', data, PUBLIC),

  /**
   * OAuth2 password flow — form-encoded, and `username` carries the email.
   * Throws ApiError with code `EMAIL_NOT_VERIFIED` (403) for an unverified
   * account; the caller routes to /verify-email instead of showing an error.
   */
  login: (email: string, password: string) =>
    api.postForm<Token>('/api/auth/login', { username: email, password }, PUBLIC),

  /** Where a newly verified account's FIRST token comes from. */
  verifyEmail: (email: string, code: string) =>
    api.post<Token>('/api/auth/verify-email', { email, code }, PUBLIC),

  /** 429 inside the cooldown, with retry_after. */
  resendOtp: (email: string, purpose: OtpPurpose = 'SIGNUP_VERIFY') =>
    api.post<OtpStatusResponse>('/api/auth/resend-otp', { email, purpose }, PUBLIC),

  /** Always 202, account or not — never reveals whether the address exists. */
  forgotPassword: (email: string) =>
    api.post<OtpStatusResponse>('/api/auth/forgot-password', { email }, PUBLIC),

  resetPassword: (email: string, code: string, newPassword: string) =>
    api.post<{ detail: string }>(
      '/api/auth/reset-password',
      { email, code, new_password: newPassword },
      PUBLIC,
    ),

  resetPasswordWithRecovery: (email: string, recoveryKey: string, newPassword: string) =>
    api.post<RecoveryResetPasswordResponse>(
      '/api/auth/reset-password-recovery',
      { email, recovery_key: recoveryKey, new_password: newPassword },
      PUBLIC,
    ),

  /** Server-side no-op; the client discarding its token is what logs you out. */
  logout: () => api.post<{ detail: string }>('/api/auth/logout'),

  /** Sliding session renewal while active / running jobs. */
  refresh: () =>
    api.post<Token>('/api/auth/refresh', undefined, {
      skipUnauthorizedHandler: true,
    }),

  /** Short-lived media-scoped token for direct `<img>` / `<iframe>` / `<audio>` URLs. */
  mediaToken: () =>
    api.post<MediaToken>('/api/auth/media-token', undefined, {
      skipUnauthorizedHandler: true,
    }),

  /**
   * Also the session probe on cold load, which is why it takes options: an
   * expired token there is an ordinary logged-out state, not a session that
   * ended under the user, so the caller passes `skipUnauthorizedHandler`.
   */
  me: (options?: RequestOptions) => api.get<UserRead>('/api/auth/me', options),
};

/* ==========================================================================
   User
   ========================================================================== */

export const userApi = {
  profile: () => api.get<UserRead>('/api/users/me'),

  /** Name and narration voice; email is read-only in v1 (Q14). */
  updateName: (name: string) => api.patch<UserRead>('/api/users/me', { name }),

  /**
   * Set the narration voice. The name is re-sent because PATCH validates it as
   * required — this endpoint updates the profile, not one field.
   */
  updateVoice: (name: string, ttsVoice: string) =>
    api.patch<UserRead>('/api/users/me', { name, tts_voice: ttsVoice }),

  /**
   * Turn "skip repeated section labels" on or off for narration.
   *
   * Same shape as `updateVoice` and for the same reason: PATCH validates `name`
   * as required, so it is re-sent. Omitting `tts_voice` leaves it alone — the
   * backend reads an absent preference as "not part of this request".
   */
  updateSkipRedundantHeadings: (name: string, skip: boolean) =>
    api.patch<UserRead>('/api/users/me', {
      name,
      tts_skip_redundant_headings: skip,
    }),

  updateCodeNarrationMode: (name: string, mode: 'ai' | 'fast') =>
    api.patch<UserRead>('/api/users/me', {
      name,
      tts_code_narration_mode: mode,
    }),

  updateTtsEngineMode: (name: string, mode: 'kokoro' | 'piper_turbo') =>
    api.patch<UserRead>('/api/users/me', {
      name,
      tts_engine_mode: mode,
    }),

  updateNarrationStyle: (name: string, style: 'auto' | 'standard' | 'story') =>
    api.patch<UserRead>('/api/users/me', {
      name,
      tts_narration_style: style,
    }),

  updateFastMode: (name: string, enabled: boolean, tier?: 'B' | 'C') =>
    api.patch<UserRead>('/api/users/me', {
      name,
      ai_fast_mode: enabled,
      ...(tier ? { ai_fast_mode_tier: tier } : {}),
    }),

  /**
   * The selectable voices.
   *
   * Served by the backend rather than hardcoded here: the catalogue is a
   * property of the installed speech model, and the two must not drift apart.
   */
  voices: () => api.get<VoiceOption[]>('/api/users/me/voices'),

  /**
   * A short spoken sample, so a voice can be heard before it is chosen.
   *
   * A blob URL for the same reason as document audio: a bearer token cannot
   * ride on a raw `<audio src>`. The caller owns the URL and must revoke it.
   */
  voiceSampleUrl: (voiceId: string) =>
    api.blobUrl(`/api/users/me/voices/${voiceId}/sample`),

  lexicon: () => api.get<PronunciationLexiconResponse>('/api/users/me/lexicon'),

  updateLexicon: (entries: PronunciationRule[]) =>
    api.put<PronunciationLexiconResponse>('/api/users/me/lexicon', { entries }),

  previewLexicon: (text: string, entries?: PronunciationRule[]) =>
    api.post<PronunciationPreviewResponse>('/api/users/me/lexicon/preview', {
      text,
      ...(entries !== undefined ? { entries } : {}),
    }),

  previewLexiconAudio: (text: string, entries?: PronunciationRule[]) =>
    api.postBlobUrl('/api/users/me/lexicon/preview-audio', {
      text,
      ...(entries !== undefined ? { entries } : {}),
    }),

  /** Step 1 of 3: verifies the current password, THEN mails a code. */
  requestPasswordChange: (currentPassword: string) =>
    api.post<OtpStatusResponse>('/api/users/me/change-password/request', {
      current_password: currentPassword,
    }),

  /** Step 3 of 3: needs the password AND the code — a code alone is not enough. */
  changePassword: (
    currentPassword: string,
    code: string | null | undefined,
    newPassword: string,
  ) =>
    api.post<{ detail: string }>(
      '/api/users/me/change-password',
      {
        current_password: currentPassword,
        ...(code ? { code } : {}),
        new_password: newPassword,
      },
      { skipUnauthorizedHandler: true },
    ),

  rotateRecoveryKey: (currentPassword: string) =>
    api.post<RecoveryKeyResponse>(
      '/api/users/me/recovery-key',
      {
        current_password: currentPassword,
      },
      { skipUnauthorizedHandler: true },
    ),
};

/* ==========================================================================
   Files
   ========================================================================== */

export interface SearchRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PageSearchResult {
  match_index: number;
  page_index: number;
  page_number: number;
  snippet: string;
  match_count: number;
  rect: SearchRect;
  page_rects: SearchRect[];
}

export const filesApi = {
  list: () => api.get<FileRead[]>('/api/files'),

  detail: (id: number) => api.get<FileDetail>(`/api/files/${id}`),

  /** Lightweight poll. Status + error ONLY — no progress field exists. */
  status: (id: number) => api.get<FileStatus>(`/api/files/${id}/status`),

  upload: (
    file: File,
    handlers?: {
      onProgress?: (p: number) => void;
      signal?: AbortSignal;
      allowDuplicate?: boolean;
    },
  ) =>
    api.upload<FileRead>(
      `/api/files/upload${handlers?.allowDuplicate ? '?allow_duplicate=true' : ''}`,
      file,
      handlers ?? {},
    ),

  cancelJob: (id: number) =>
    api.post<FileStatus>(`/api/files/${id}/cancel`),

  /** Seed a ready-to-explore sample showcase document for instant demo/testing. */
  createSample: () => api.post<FileRead>('/api/files/sample'),

  /**
   * OCR / image understanding.
   *
   * Auto-triggered for PENDING_OCR (nothing works without it). For the optional
   * embedded-image path this is user-initiated, and MUST NOT be called on
   * Tier C — the backend returns 400 there, by design.
   */
  process: (id: number, selectedImages?: number[], reanalyze = false) => {
    const body: { selected_images?: number[]; reanalyze?: boolean } = {};
    if (selectedImages && selectedImages.length > 0) {
      body.selected_images = selectedImages;
    }
    if (reanalyze) {
      body.reanalyze = true;
    }
    return Object.keys(body).length > 0
      ? api.post<FileDetail>(`/api/files/${id}/process`, body)
      : api.post<FileDetail>(`/api/files/${id}/process`);
  },

  /** Preview metadata & smart-filter hints for extracted embedded visuals. */
  embeddedImages: (id: number) =>
    api.get<EmbeddedImagesListResponse>(`/api/files/${id}/embedded`),

  /** All tiers. 409 if a job is running or the file isn't ready. */
  summarize: (id: number, options?: SummarizeOptions) =>
    api.post<FileDetail>(`/api/files/${id}/summarize`, options),

  /** Tiers A/B only — 400 on Tier C. Gate with `canExplain(tier)` first. */
  explain: (id: number, options?: ExplainOptions) =>
    api.post<FileDetail>(`/api/files/${id}/explain`, options),

  /**
   * Save the user's own edit to one mode's text.
   *
   * For Summarize/Explain the backend records this as a turn in the same
   * refinement thread, so the version history stays single and complete.
   */
  editContent: (id: number, mode: OutputMode, text: string) =>
    api.patch<FileDetail>(`/api/files/${id}/content`, { mode, text }),

  rewriteSelection: (id: number, payload: RewriteSelectionRequest) =>
    api.post<RewriteSelectionResponse>(`/api/files/${id}/rewrite-selection`, payload),

  /**
   * Follow the text of a running Summarize/Explain job as it is produced.
   *
   * Purely a view of work already happening — the result is written to the
   * database by the background task whether anyone watches or not.
   */
  followGeneration: (
    id: number,
    onLine: (value: Record<string, unknown>) => void,
    signal?: AbortSignal,
  ) => api.streamNdjson(`/api/files/${id}/stream`, onLine, signal),

  /** Cascades: deletes the record, the upload, and any generated audio. */
  remove: (id: number) => api.delete<void>(`/api/files/${id}`),

  /** Move a document into a Subject Folder (or unfiled when null). */
  assignCollection: (id: number, collectionId: number | null) =>
    api.patch<FileRead>(`/api/files/${id}/collection`, { collection_id: collectionId }),

  /** Authenticated blob URL to stream the original uploaded file (PDF, PPTX, etc.) for Split View */
  rawBlobUrl: (id: number, download = false) =>
    api.blobUrl(`/api/files/${id}/raw${download ? '?download=true' : ''}`),

  /** Direct raw file URL (for download links or authenticated tokens) */
  rawUrl: (id: number) => api.url(`/api/files/${id}/raw`),

  /** Direct raw media URL with short-lived media token (for image thumbnails) */
  rawMediaUrl: (id: number, token?: string | null) => {
    const activeToken = token ?? mediaTokenStore.getCached();
    return api.url(
      `/api/files/${id}/raw${activeToken ? `?mt=${encodeURIComponent(activeToken)}` : ''}`,
    );
  },

  /** Direct URL to serve extracted embedded diagram / slide images via short-lived media token */
  embeddedImageUrl: (fileId: number, imageName: string, token?: string | null) => {
    const activeToken = token ?? mediaTokenStore.getCached();
    const query = activeToken ? `?mt=${encodeURIComponent(activeToken)}` : '';
    return api.url(`/api/files/${fileId}/embedded/${imageName}${query}`);
  },

  /** Document preview pages info */
  pagesInfo: (id: number) =>
    api.get<{ page_count: number; has_preview: boolean; filename: string }>(`/api/files/${id}/pages/info`),

  /** Authenticated blob URL to stream rendered page image */
  pageBlobUrl: (id: number, pageNum: number) =>
    api.blobUrl(`/api/files/${id}/pages/${pageNum}`),

  /** Direct URL to serve rendered document preview page (supports ?mt= and ?thumb=true) */
  pageImageUrl: (
    fileId: number,
    pageNum: number,
    token?: string | null,
    opts?: { thumb?: boolean },
  ) => {
    const activeToken = token ?? mediaTokenStore.getCached();
    const qs = new URLSearchParams();
    if (opts?.thumb) qs.set('thumb', 'true');
    if (activeToken) qs.set('mt', activeToken);
    const suffix = qs.toString();
    return api.url(`/api/files/${fileId}/pages/${pageNum}${suffix ? `?${suffix}` : ''}`);
  },

  /** Search within document pages and get matching pages with snippets */
  searchPages: (id: number, q: string) =>
    api.get<PageSearchResult[]>(`/api/files/${id}/pages/search?q=${encodeURIComponent(q)}`),
};

/* ==========================================================================
   Audio
   ========================================================================== */

export const audioApi = {
  generate: (id: number, mode: OutputMode) =>
    api.post<AudioJobResponse>(`/api/files/${id}/audio`, { mode }),

  /** Passages this document will not read aloud. */
  mutedLines: (id: number) =>
    api.get<{ lines: string[]; phrases?: string[] }>(`/api/files/${id}/narration/muted`),

  /**
   * Replace the muted set.
   *
   * The whole set rather than a delta, matching the endpoint: the page always
   * knows everything it is showing as muted, and replacing makes a retry after
   * a dropped connection harmless.
   */
  setMutedLines: (id: number, lines: string[], phrases?: string[]) =>
    api.put<{ lines: string[]; phrases?: string[] }>(`/api/files/${id}/narration/muted`, {
      lines,
      phrases: phrases ?? [],
    }),

  /**
   * Availability for one mode, plus `by_mode` covering all three.
   *
   * The result page needs every mode at once — it marks "Listen" done only for
   * the mode on screen, and offers play instead of regenerate only where a
   * recording exists.
   */
  info: (id: number, mode?: OutputMode) =>
    api.get<AudioInfo>(
      `/api/files/${id}/audio/info${mode ? `?mode=${mode}` : ''}`,
    ),

  /**
   * Playback source. Fetched as a blob because a bearer token cannot ride on a
   * raw `<audio src>`. The caller owns the returned URL and must revoke it.
   *
   * `mode` picks which reading to play; omitting it plays the most recent, so
   * older callers keep working.
   */
  /**
   * Direct HTTP Range streaming URL authorized via short-lived media token (`?mt=`).
   * Lets `<audio>` seek and stream immediately without loading huge WAVs into RAM.
   */
  streamUrl: async (id: number, mode?: OutputMode) => {
    const mt = await mediaTokenStore.ensure();
    if (!mt) {
      return api.blobUrl(`/api/files/${id}/audio${mode ? `?mode=${mode}` : ''}`);
    }
    const params = new URLSearchParams();
    if (mode) params.set('mode', mode);
    params.set('mt', mt);
    return api.url(`/api/files/${id}/audio?${params.toString()}`);
  },

  downloadUrl: (id: number, mode?: OutputMode) =>
    api.blobUrl(
      `/api/files/${id}/audio/download${mode ? `?mode=${mode}` : ''}`,
    ),

  timings: (id: number, mode: OutputMode) =>
    api.get<AudioTimingsResponse>(`/api/files/${id}/audio/timings?mode=${mode}`),

  liveStatus: (id: number, mode: OutputMode) =>
    api.get<AudioLiveStatus>(`/api/files/${id}/audio/live?mode=${mode}`),

  liveChunkUrl: async (id: number, chunkIndex: number, mode: OutputMode) => {
    const mt = await mediaTokenStore.ensure();
    if (!mt) {
      return api.blobUrl(
        `/api/files/${id}/audio/live/${chunkIndex}?mode=${mode}`,
      );
    }
    const params = new URLSearchParams();
    params.set('mode', mode);
    params.set('mt', mt);
    return api.url(`/api/files/${id}/audio/live/${chunkIndex}?${params.toString()}`);
  },

  seekPriority: (
    id: number,
    payload: { mode: OutputMode; target_segment?: number; char_ratio?: number },
  ) =>
    api.post<{ accepted: boolean; target_segment: number; ready: boolean }>(
      `/api/files/${id}/audio/live/seek-priority`,
      payload,
    ),

  liveSegmentUrl: async (
    id: number,
    segmentIndex: number,
    mode: OutputMode,
  ) => {
    const mt = await mediaTokenStore.ensure();
    if (!mt) {
      return api.blobUrl(
        `/api/files/${id}/audio/live/segment/${segmentIndex}?mode=${mode}`,
      );
    }
    const params = new URLSearchParams();
    params.set('mode', mode);
    params.set('mt', mt);
    return api.url(
      `/api/files/${id}/audio/live/segment/${segmentIndex}?${params.toString()}`,
    );
  },
};

/* ==========================================================================
   History
   ========================================================================== */

export const historyApi = {
  /** `limit` is CAPPED server-side rather than rejected, so over-asking is safe. */
  list: (params: {
    limit?: number;
    offset?: number;
    status?: ProcessingStatus;
    search?: string;
  } = {}) => {
    const query = new URLSearchParams();
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.offset !== undefined) query.set('offset', String(params.offset));
    if (params.status) query.set('status', params.status);
    if (params.search) query.set('search', params.search);
    const suffix = query.toString();
    return api.get<HistoryList>(`/api/history${suffix ? `?${suffix}` : ''}`);
  },

  detail: (fileId: number) => api.get<HistoryDetail>(`/api/history/${fileId}`),
};

/* ==========================================================================
   System & first-run setup
   ========================================================================== */

export const systemApi = {
  tier: () => api.get<TierInfo>('/api/system/tier'),

  setup: () => api.get<SetupOverview>('/api/system/setup'),

  /** 400 if the tier is heavier than the hardware supports or warning unacknowledged. */
  selectTier: (tier: Tier, acknowledgeWarning = false) =>
    api.post<SelectTierResponse>('/api/system/setup/select', {
      tier,
      acknowledge_warning: acknowledgeWarning,
    }),

  fastModeStatus: () => api.get<FastModeStatus>('/api/system/fast-mode/status'),

  downloadFastMode: (tier: 'B' | 'C' = 'C') =>
    api.post<DownloadProgress>('/api/system/fast-mode/download', { tier }),

  ttsAccelStatus: () => api.get<TtsAccelStatus>('/api/system/tts-accel/status'),

  downloadTtsAccel: (precision: 'fp32' | 'fp16' | 'int8' = 'fp32') =>
    api.post<DownloadProgress>('/api/system/tts-accel/download', { precision }),

  configureTtsAccel: (payload: {
    enabled?: boolean;
    precision?: 'fp32' | 'fp16' | 'int8';
    use_gpu?: boolean;
  }) => api.patch<TtsAccelStatus>('/api/system/tts-accel/config', payload),

  removeTtsAccel: () => api.delete<TtsAccelStatus>('/api/system/tts-accel'),

  downloadTtsRuntime: () =>
    api.post<DownloadProgress>('/api/system/tts-accel/runtime/download'),

  removeTtsRuntime: () => api.delete<TtsAccelStatus>('/api/system/tts-accel/runtime'),

  piperStatus: () =>
    api.get<{
      voice_id: string;
      runtime_available: boolean;
      installed: boolean;
      downloading: boolean;
      approx_size_mb: number;
    }>('/api/system/tts-accel/piper/status'),

  downloadPiper: () => api.post<DownloadProgress>('/api/system/tts-accel/piper/download'),

  removePiper: () =>
    api.delete<{
      voice_id: string;
      runtime_available: boolean;
      installed: boolean;
      downloading: boolean;
      approx_size_mb: number;
    }>('/api/system/tts-accel/piper'),

  cpuVisionStatus: () =>
    api.get<{
      model: string;
      installed: boolean;
      enabled: boolean;
      recommended: boolean;
      downloading: boolean;
      approx_size_mb: number;
    }>('/api/system/vision-cpu/status'),

  downloadCpuVision: () => api.post<DownloadProgress>('/api/system/vision-cpu/download'),

  embeddingsStatus: () =>
    api.get<{
      model_id: string;
      runtime_available: boolean;
      installed: boolean;
      downloading: boolean;
      approx_size_mb: number;
    }>('/api/system/embeddings/status'),

  downloadEmbeddings: () => api.post<DownloadProgress>('/api/system/embeddings/download'),

  removeEmbeddings: () =>
    api.delete<{
      model_id: string;
      runtime_available: boolean;
      installed: boolean;
      downloading: boolean;
      approx_size_mb: number;
    }>('/api/system/embeddings'),

  sttStatus: () =>
    api.get<{
      active_engine: string;
      moonshine_installed: boolean;
      moonshine_downloading: boolean;
      moonshine_size_mb: number;
      whisper_installed: boolean;
    }>('/api/system/stt/status'),

  downloadMoonshine: () => api.post<DownloadProgress>('/api/system/stt/moonshine/download'),

  removeMoonshine: () =>
    api.delete<{
      active_engine: string;
      moonshine_installed: boolean;
      moonshine_downloading: boolean;
      moonshine_size_mb: number;
      whisper_installed: boolean;
    }>('/api/system/stt/moonshine'),

  llmEngineStatus: () =>
    api.get<{
      engine: 'ollama' | 'llama_server';
      quant_profile: 'standard' | 'compact';
      speculative_draft_model: string | null;
      llama_server_available: boolean;
      llama_server_binary: string | null;
      llama_server_running: boolean;
      llama_server_backend?: string;
      kv_prefix_reuse: boolean;
    }>('/api/system/llm-engine/status'),

  configureLlmEngine: (payload: {
    engine?: 'ollama' | 'llama_server';
    quant_profile?: 'standard' | 'compact';
    speculative_draft_model?: string | null;
  }) =>
    api.patch<{
      engine: 'ollama' | 'llama_server';
      quant_profile: 'standard' | 'compact';
      speculative_draft_model: string | null;
      llama_server_available: boolean;
      llama_server_binary: string | null;
      llama_server_running: boolean;
      llama_server_backend?: string;
      kv_prefix_reuse: boolean;
    }>('/api/system/llm-engine/config', payload),

  eventsUrl: async () => {
    const mt = await mediaTokenStore.ensure();
    return mt ? api.url(`/api/system/events?mt=${encodeURIComponent(mt)}`) : null;
  },

  /** 400 if no tier is selected, 409 if a download is already running. */
  startDownload: () => api.post<DownloadProgress>('/api/system/setup/download'),

  /** 404 until a download has been started at least once. */
  progress: () => api.get<DownloadProgress>('/api/system/setup/progress'),

  /** Cooperatively cancel an active backend model or accelerator download. */
  cancelDownload: () => api.post<DownloadProgress>('/api/system/setup/cancel'),

  /** Disk usage statistics for temporary audio, extraction, and voice-sample caches. */
  cacheStats: () => api.get<CacheStatsResponse>('/api/system/cache'),

  /** Clear temporary audio, extraction, and voice-sample caches without touching user documents. */
  clearCaches: () => api.delete<CacheClearResponse>('/api/system/cache'),

  /** Removes other tiers' weights after a switch. */
  cleanup: () =>
    api.post<{ kept_tier: string; removed: string[] }>('/api/system/setup/cleanup'),

  transcribe: (audioBlob: Blob) => {
    const form = new FormData();
    form.append('file', audioBlob, 'query.wav');
    return api.post<TranscribeResponse>('/api/system/transcribe', form);
  },
};

/* ==========================================================================
   Contact (public)
   ========================================================================== */

export const contactApi = {
  send: (data: ContactCreate) =>
    api.post<{ detail: string }>('/api/contact', data, PUBLIC),
};

/* ==========================================================================
   Refinement conversation (backend §12.9) — Tiers A/B only, like Explain
   ========================================================================== */
export const refinementApi = {
  /** The thread for one (file, mode). Also reports whether refining is possible. */
  thread: (id: number, mode: RefinableMode) =>
    api.get<RefinementThread>(`/api/files/${id}/refine/${mode}`),

  /**
   * Queue one instruction. Returns immediately — the work runs as a
   * BackgroundTask, so callers poll the file's status like summarize/explain.
   * 400 on Tier C or when there is no output to refine yet.
   */
  refine: (id: number, mode: RefinableMode, instruction: string) =>
    api.post<FileDetail>(`/api/files/${id}/refine/${mode}`, { instruction }),

  /**
   * Re-instate an earlier version. Synchronous (it copies stored text, no model),
   * and it APPENDS a turn rather than truncating — so it returns the new thread.
   */
  restore: (id: number, mode: RefinableMode, turnIndex: number) =>
    api.post<RefinementThread>(
      `/api/files/${id}/refine/${mode}/restore/${turnIndex}`,
    ),

  /** Discard the conversation. The current text is deliberately kept. */
  clear: (id: number, mode: RefinableMode) =>
    api.delete<void>(`/api/files/${id}/refine/${mode}`),

  /** Version history thread for any output mode (full_text, summarize, explain). */
  versions: (id: number, mode: OutputMode) =>
    api.get<RefinementThread>(`/api/files/${id}/versions/${mode}`),

  /** Restore a version turn across any output mode. */
  restoreVersion: (id: number, mode: OutputMode, turnIndex: number) =>
    api.post<RefinementThread>(
      `/api/files/${id}/versions/${mode}/restore/${turnIndex}`,
    ),

  /** Discard saved version history for any output mode. */
  clearVersions: (id: number, mode: OutputMode) =>
    api.delete<void>(`/api/files/${id}/versions/${mode}`),
};

/* ==========================================================================
   Profile picture (backend §5.12)
   ========================================================================== */
export const avatarApi = {
  /**
   * The caller's picture as an object URL.
   *
   * Fetched as a blob for the same reason as audio: the endpoint is
   * authenticated and a bearer token cannot ride on an `<img src>`. Callers must
   * revoke the URL when done.
   */
  url: () => api.blobUrl('/api/users/me/avatar'),

  upload: (file: File) => {
    const body = new FormData();
    body.append('file', file);
    return api.put<UserRead>('/api/users/me/avatar', body);
  },

  /** Back to the generated initials. */
  remove: () => api.delete<UserRead>('/api/users/me/avatar'),
};

/* ==========================================================================
   Formatted export (backend §5.13)
   ========================================================================== */
export const exportApi = {
  /**
   * The chosen output as a Word document, with headings and bullets preserved.
   *
   * Fetched as a blob for the usual reason — the endpoint is authenticated, so a
   * plain link cannot carry the bearer token. The caller owns the returned URL
   * and must revoke it.
   */
  docxUrl: (id: number, mode: OutputMode) =>
    api.blobUrl(`/api/files/${id}/export/${mode}`),
  clipboardPayload: (id: number, mode: OutputMode) =>
    api.get<{ html: string; rtf: string; text: string }>(
      `/api/files/${id}/export/${mode}/clipboard`,
    ),
};


/* ==========================================================================
   Study Intelligence & Interactive Q&A (Impl. Ref. §12.26)
   ========================================================================== */

export interface DocumentChatResponse {
  answer: string;
  citations: string[];
}

export interface FlashcardItem {
  front: string;
  back: string;
  tag: string;
}

export interface QuizItem {
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
}

export interface StudyPackRequest {
  num_cards?: number;
  num_quiz?: number;
  avoid_items?: string[];
}

export interface StudyPackResponse {
  flashcards: FlashcardItem[];
  quiz: QuizItem[];
  is_fallback?: boolean;
  progress?: StudyPackProgress | null;
}

export interface PodcastDialogueItem {
  speaker: string;
  line: string;
  start_time?: number;
  end_time?: number;
}

export interface PodcastRequest {
  depth?: 'quick' | 'comprehensive' | 'custom';
  selected_topics?: string[];
  duo?: 'bella_michael' | 'heart_adam' | 'nicole_sky' | 'adam_michael';
}

export interface PodcastResponse {
  title: string;
  dialogue: PodcastDialogueItem[];
  full_transcript: string;
  has_audio?: boolean;
  audio_url?: string | null;
  duration_seconds?: number;
  duo?: string;
  depth?: string;
}

export interface ConceptMapResponse {
  mermaid: string;
}

export type DiagramNodeShape =
  | 'process'
  | 'decision'
  | 'database'
  | 'terminal'
  | 'class'
  | 'note';

export type DiagramNodeColor =
  | 'blue'
  | 'mint'
  | 'amber'
  | 'coral'
  | 'purple'
  | 'slate';

export type DiagramFontFamily = 'sans' | 'serif' | 'mono' | 'hand';
export type DiagramStrokePattern =
  | 'solid'
  | 'dashed'
  | 'dashed_wide'
  | 'long_dash'
  | 'dash_dot'
  | 'dotted_dense'
  | 'dotted'
  | 'dotted_wide';
export type DiagramLabelPosition = 'auto' | 'center' | 'top' | 'bottom' | 'left' | 'right';
export type DiagramEdgeRouting = 'smoothstep' | 'step' | 'default' | 'straight';
export type DiagramLineBendMode = 'polyline' | 'curve' | 'arc';

export interface DiagramLineEndpointAnchor {
  nodeId: string;
  portId: string;
}
export type DiagramEdgeMarkerKind =
  | 'none'
  | 'arrowclosed'
  | 'arrowclosed_thin'
  | 'arrow'
  | 'arrow_thin'
  | 'open_half'
  | 'trianglefilled_thin'
  | 'half_filled'
  | 'circlefilled'
  | 'diamondfilled'
  | 'diamondfilled_thin'
  | 'classic_open'
  | 'arrow_barbed'
  | 'triangle'
  | 'trianglefilled'
  | 'triangle_thin'
  | 'half_hollow'
  | 'circle'
  | 'diamond'
  | 'diamond_thin'
  | 'box'
  | 'box_filled'
  | 'socket'
  | 'slash'
  | 'cross'
  | 'circle_plus'
  | 'circle_small'
  | 'tee'
  | 'crow_one'
  | 'crow_only_one'
  | 'crow_many'
  | 'crow_one_many'
  | 'crow_zero_one'
  | 'crow_zero_many'
  | 'crowfoot'
  | 'double_triangle'
  | 'double_trianglefilled';

export interface DiagramNodeStyleProps {
  fillEnabled?: boolean;
  fillColor?: string;
  gradientEnabled?: boolean;
  gradientColor?: string;
  gradientDirection?: 'south' | 'north' | 'east' | 'west';
  strokeEnabled?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  strokePattern?: DiagramStrokePattern;
  rounded?: boolean;
  opacity?: number;
  shadow?: boolean;
  fontFamily?: DiagramFontFamily;
  fontSize?: number;
  fontBold?: boolean;
  fontItalic?: boolean;
  fontUnderline?: boolean;
  textAlign?: 'left' | 'center' | 'right';
  verticalAlign?: 'top' | 'middle' | 'bottom';
  labelPosition?: DiagramLabelPosition;
  fontColor?: string;
  labelBgEnabled?: boolean;
  labelBgColor?: string;
  textOpacity?: number;
  labelOffsetX?: number;
  labelOffsetY?: number;
  rotation?: number;
  flipH?: boolean;
  flipV?: boolean;
  aspectLocked?: boolean;
  lineStart?: { x: number; y: number };
  lineEnd?: { x: number; y: number };
  lineControl?: { x: number; y: number } | null;
  lineWaypoints?: Array<{ x: number; y: number }>;
  lineBendMode?: DiagramLineBendMode;
  lineRounded?: boolean;
  lineCornerRadius?: number;
  lineStartAnchor?: DiagramLineEndpointAnchor | null;
  lineEndAnchor?: DiagramLineEndpointAnchor | null;
  lineMarkerStart?: DiagramEdgeMarkerKind;
  lineMarkerEnd?: DiagramEdgeMarkerKind;
}

export interface DiagramEdgeStyleProps {
  strokeColor?: string;
  strokeWidth?: number;
  strokePattern?: DiagramStrokePattern;
  markerStart?: DiagramEdgeMarkerKind;
  markerEnd?: DiagramEdgeMarkerKind;
  markerStartSize?: number;
  markerEndSize?: number;
  curveOffsetX?: number;
  curveOffsetY?: number;
  waypoints?: Array<{ x: number; y: number }>;
  bendMode?: DiagramLineBendMode;
  roundedCorners?: boolean;
  cornerRadius?: number;
  stepOffset?: number;
  labelOffsetX?: number;
  labelOffsetY?: number;
  opacity?: number;
  shadow?: boolean;
  fontFamily?: DiagramFontFamily;
  fontSize?: number;
  fontBold?: boolean;
  fontItalic?: boolean;
  fontUnderline?: boolean;
  fontColor?: string;
  labelBgEnabled?: boolean;
  labelBgColor?: string;
  labelBorderColor?: string;
  textOpacity?: number;
}

export interface DiagramNodeSpec {
  id: string;
  label: string;
  subtitle?: string;
  shape: DiagramNodeShape;
  shape_id?: string | null;
  color: DiagramNodeColor;
  width?: number | null;
  height?: number | null;
  position?: { x: number; y: number } | null;
  parent_id?: string | null;
  custom_svg?: string | null;
  custom_viewbox?: string | null;
  image_data?: string | null;
  style_props?: DiagramNodeStyleProps | null;
  z_index?: number | null;
  locked?: boolean | null;
}

export interface DiagramEdgeSpec {
  id: string;
  source: string;
  target: string;
  source_handle?: string | null;
  target_handle?: string | null;
  label?: string;
  style?: 'solid' | 'dashed';
  edge_type?: DiagramEdgeRouting;
  animated?: boolean;
  style_props?: DiagramEdgeStyleProps | null;
  z_index?: number | null;
  locked?: boolean | null;
}

export interface DiagramCanvasBackground {
  enabled: boolean;
  mode: 'grid' | 'solid';
  color?: string;
}

export interface DiagramFlowState {
  nodes: DiagramNodeSpec[];
  edges: DiagramEdgeSpec[];
  direction: 'TB' | 'LR';
  background?: DiagramCanvasBackground | null;
}

export interface DiagramWhiteboardState {
  elements: Array<Record<string, unknown>>;
  app_state: Record<string, unknown>;
}

export interface DiagramStudioState {
  active_engine: 'flow' | 'whiteboard';
  diagram_type: string;
  title: string;
  flow: DiagramFlowState;
  whiteboard: DiagramWhiteboardState;
  updated_at?: string | null;
  ai_generated?: boolean;
}

export interface DiagramGenerateRequest {
  diagram_type?: 'auto' | 'flowchart' | 'architecture' | 'class' | 'concept' | 'sequence';
  prompt?: string;
  direction?: 'TB' | 'LR';
  use_document_context?: boolean;
}

export interface DiagramGenerateResponse {
  title: string;
  diagram_type: string;
  flow: DiagramFlowState;
  is_fallback: boolean;
}

export interface DiagramSketchRecognizeResponse {
  guessed_name: string;
  search_keywords: string[];
  suggested_shape_ids: string[];
  reconstructed_svg?: string | null;
}

export interface DiagramPreviewNode {
  x: number;
  y: number;
  w: number;
  h: number;
  shape: string;
  color: string;
}

export interface DiagramSummary {
  id: number;
  file_id?: number | null;
  filename?: string | null;
  title: string;
  diagram_type: string;
  node_count: number;
  edge_count: number;
  ai_generated: boolean;
  preview_nodes: DiagramPreviewNode[];
  created_at: string;
  updated_at: string;
}

export interface DiagramDetail extends DiagramSummary {
  state: DiagramStudioState;
}

export interface DiagramCreateRequest {
  title: string;
  file_id?: number | null;
  diagram_type?: string;
  state?: DiagramStudioState;
}

export interface DiagramUpdateRequest {
  title?: string;
  diagram_type?: string;
  file_id?: number | null;
  state?: DiagramStudioState;
}

export interface FileSearchResult {
  file_id: number;
  filename: string;
  matched_field: string;
  snippet: string;
  created_at: string;
}

export const studyApi = {
  chat: (
    fileId: number,
    message: string,
    history: Array<{ role: string; content: string }> = [],
    signal?: AbortSignal,
  ) =>
    trackSyncJob(
      api.post<DocumentChatResponse>(
        `/api/files/${fileId}/chat`,
        { message, history },
        { signal },
      ),
    ),

  extractiveChat: (fileId: number, message: string, signal?: AbortSignal) =>
    api.post<DocumentChatResponse>(
      `/api/files/${fileId}/chat/extractive`,
      {
        message,
        history: [],
      },
      { signal },
    ),

  getStudyPack: (fileId: number, signal?: AbortSignal) =>
    trackSyncJob(
      api.get<StudyPackResponse>(`/api/files/${fileId}/study-pack`, { signal }),
    ),

  generateStudyPack: (
    fileId: number,
    options?: StudyPackRequest,
    signal?: AbortSignal,
  ) =>
    trackSyncJob(
      api.post<StudyPackResponse>(
        `/api/files/${fileId}/study-pack`,
        options ?? { num_cards: 5, num_quiz: 5 },
        { signal },
      ),
    ),

  saveStudyPackProgress: (fileId: number, payload: StudyPackProgressUpdate) =>
    api.put<StudyPackProgress>(`/api/files/${fileId}/study-pack/progress`, payload),

  studyPackExportUrl: (fileId: number) =>
    api.blobUrl(`/api/files/${fileId}/study-pack/export?format=docx`),

  generatePodcast: (
    fileId: number,
    options?: PodcastRequest,
    signal?: AbortSignal,
  ) =>
    trackSyncJob(
      api.post<PodcastResponse>(
        `/api/files/${fileId}/podcast`,
        options ?? { depth: 'quick', duo: 'bella_michael' },
        { signal },
      ),
    ),

  getHeadings: (fileId: number, source: 'auto' | 'extracted' | 'summary' = 'auto') =>
    api.get<{ headings: string[] }>(
      `/api/files/${fileId}/headings${source !== 'auto' ? `?source=${source}` : ''}`,
    ),

  podcastAudioUrl: (fileId: number, token?: string | null) =>
    buildPodcastAudioUrl(fileId, token ?? mediaTokenStore.getCached(), getApiBaseUrl()),

  podcastAudioBlobUrl: (fileId: number) =>
    api.blobUrl(`/api/files/${fileId}/podcast/audio`),

  getConceptMap: (fileId: number) =>
    api.get<ConceptMapResponse>(`/api/files/${fileId}/concept-map`),

  generateConceptMap: (fileId: number, force = false, signal?: AbortSignal) =>
    trackSyncJob(
      api.post<ConceptMapResponse>(
        `/api/files/${fileId}/concept-map`,
        { force },
        { signal },
      ),
    ),

  getDiagram: (fileId: number) =>
    api.get<DiagramStudioState>(`/api/files/${fileId}/diagram`),

  saveDiagram: (fileId: number, state: DiagramStudioState) =>
    api.put<DiagramStudioState>(`/api/files/${fileId}/diagram`, state),

  generateDiagram: (
    fileId: number,
    payload: DiagramGenerateRequest,
    signal?: AbortSignal,
  ) =>
    trackSyncJob(
      api.post<DiagramGenerateResponse>(
        `/api/files/${fileId}/diagram/generate`,
        payload,
        { signal },
      ),
    ),

  recognizeSketch: (fileId: number, imageBase64: string) =>
    trackSyncJob(
      api.post<DiagramSketchRecognizeResponse>(
        `/api/files/${fileId}/diagram/recognize-sketch`,
        {
          image_base64: imageBase64,
        },
      ),
    ),

  codeStudy: (
    fileId: number,
    payload: { code: string; language?: string | null; action: 'explain' | 'flowchart' },
  ) =>
    trackSyncJob(
      api.post<CodeStudyResponse>(`/api/files/${fileId}/code-study`, payload),
    ),
};

export const diagramsApi = {
  list: (params?: {
    fileId?: number | null;
    scope?: 'all' | 'standalone' | 'linked';
    q?: string;
  }) => {
    const sp = new URLSearchParams();
    if (typeof params?.fileId === 'number') sp.set('file_id', String(params.fileId));
    if (params?.scope) sp.set('scope', params.scope);
    if (params?.q?.trim()) sp.set('q', params.q.trim());
    const qs = sp.toString();
    return api.get<DiagramSummary[]>(`/api/diagrams${qs ? `?${qs}` : ''}`);
  },
  create: (payload: DiagramCreateRequest) =>
    api.post<DiagramDetail>('/api/diagrams', payload),
  get: (id: number) => api.get<DiagramDetail>(`/api/diagrams/${id}`),
  update: (id: number, payload: DiagramUpdateRequest) =>
    api.put<DiagramDetail>(`/api/diagrams/${id}`, payload),
  duplicate: (id: number, title?: string) =>
    api.post<DiagramDetail>(`/api/diagrams/${id}/duplicate`, title ? { title } : {}),
  remove: (id: number) => api.delete<void>(`/api/diagrams/${id}`),
  generate: (payload: DiagramGenerateRequest, signal?: AbortSignal) =>
    trackSyncJob(
      api.post<DiagramGenerateResponse>('/api/diagrams/generate', payload, { signal }),
    ),
  recognizeSketch: (imageBase64: string) =>
    trackSyncJob(
      api.post<DiagramSketchRecognizeResponse>('/api/diagrams/recognize-sketch', {
        image_base64: imageBase64,
      }),
    ),
};

export const collectionsApi = {
  list: () => api.get<DocumentCollection[]>('/api/collections'),
  create: (payload: CollectionCreate) =>
    api.post<DocumentCollection>('/api/collections', payload),
  update: (id: number, payload: CollectionUpdate) =>
    api.patch<DocumentCollection>(`/api/collections/${id}`, payload),
  remove: (id: number) => api.delete<void>(`/api/collections/${id}`),
  bulkAssign: (fileIds: number[], collectionId: number | null) =>
    api.post<{ updated: number }>('/api/collections/bulk-assign', {
      file_ids: fileIds,
      collection_id: collectionId,
    }),
  chat: (
    collectionId: number,
    question: string,
    history: Array<{ role: string; content: string }> = [],
    signal?: AbortSignal,
  ) =>
    trackSyncJob(
      api.post<CollectionChatResponse>(
        `/api/collections/${collectionId}/chat`,
        {
          question,
          history,
        },
        { signal },
      ),
    ),
};

export const searchApi = {
  search: (query: string) =>
    api.get<FileSearchResult[]>(`/api/files/search?q=${encodeURIComponent(query)}`),
};

/* ==========================================================================
   Document Highlights & Study Margin Notes
   ========================================================================== */
export const notesApi = {
  list: (fileId: number) =>
    api.get<StudyNotesListResponse>(`/api/files/${fileId}/notes`),

  create: (fileId: number, payload: StudyNoteCreate) =>
    api.post<StudyNote>(`/api/files/${fileId}/notes`, payload),

  update: (fileId: number, noteId: string, payload: StudyNoteUpdate) =>
    api.patch<StudyNote>(`/api/files/${fileId}/notes/${noteId}`, payload),

  remove: (fileId: number, noteId: string) =>
    api.delete<void>(`/api/files/${fileId}/notes/${noteId}`),

  exportDocxUrl: (fileId: number, payload: StudyNotesExportRequest) =>
    api.postBlobUrl(`/api/files/${fileId}/notes/export`, payload),
};
