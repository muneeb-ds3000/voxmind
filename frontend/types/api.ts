/**
 * The API contract — SINGLE SOURCE for every backend response shape.
 *
 * Transcribed from the live OpenAPI schema (`GET /openapi.json`), not from
 * documentation. Brief §8.2b required this verification; three assumptions in
 * the brief turned out to be wrong, which is exactly why field names live in
 * one file: correcting them cost a rename here instead of a hunt through a
 * dozen components.
 *
 * RULES
 *  1. No component, hook, or view reads a raw response field inline. Screens
 *     import these types and the derived selectors below — nothing else.
 *  2. Enum casing is NOT uniform (see below). Always compare against these
 *     unions, never a hand-typed string literal; TypeScript cannot catch a
 *     typo'd string compared against `string`.
 */

/* ==========================================================================
   Enums — note the inconsistent casing. This is real, and it bites.
   ========================================================================== */

/** UPPERCASE. Full pipeline lifecycle, shared by every module. */
export type ProcessingStatus =
  | 'UPLOADED'
  | 'EXTRACTING'
  | 'EXTRACTED'
  | 'PENDING_OCR'
  | 'SUMMARIZING'
  | 'GENERATING_AUDIO'
  | 'COMPLETED'
  | 'FAILED';

/** UPPERCASE. A PDF may be reclassified DOCUMENT -> SCANNED_PDF mid-extraction. */
export type FileCategory = 'DOCUMENT' | 'IMAGE' | 'SCANNED_PDF';

/** UPPERCASE. How `extracted_text` was produced — the provenance discriminator. */
export type ExtractionMethod =
  | 'DOCUMENT_PARSE'
  | 'OCR'
  | 'IMAGE_DESCRIPTION'
  | 'NONE';

/** UPPERCASE. */
export type FileType =
  | 'PDF' | 'DOCX' | 'TXT' | 'EPUB' | 'PPTX' | 'DOC' | 'PPT' | 'RTF' | 'MARKDOWN'
  | 'JPG' | 'PNG' | 'TIFF' | 'HEIC' | 'WEBP';

/** lowercase — the ONE lowercase enum in the API. Sent in the audio request body. */
export type OutputMode = 'full_text' | 'summarize' | 'explain';

/** UPPERCASE. `D` = extractive only; `BELOW_MIN` = under the 4 GB floor. */
export type Tier = 'A' | 'B' | 'C' | 'D' | 'BELOW_MIN';

export const hasLlm = (tier: Tier | null | undefined): boolean =>
  tier === 'A' || tier === 'B' || tier === 'C';

/** UPPERCASE. Which flow a one-time code belongs to. */
export type OtpPurpose = 'SIGNUP_VERIFY' | 'PASSWORD_RESET' | 'PASSWORD_CHANGE';

/* ==========================================================================
   Auth & user
   ========================================================================== */

/** One selectable narration voice, as offered by the backend. */
export interface VoiceOption {
  id: string;
  label: string;
  /** "female" | "male" — kept as a string, since it mirrors the API verbatim. */
  sex: string;
  /** "American" | "British". */
  accent: string;
}

export interface UserRead {
  id: number;
  name: string;
  email: string;
  role: string;
  is_active: boolean;
  /** The whole /app area is gated on this (brief §3.2). */
  is_verified: boolean;
  /**
   * Whether a custom profile picture exists (§5.12).
   *
   * A flag, not a path: the image is private and reachable only through the
   * authenticated avatar endpoint, so the client can't use a URL anyway. This
   * just says whether to fetch one or fall back to generated initials.
   */
  has_avatar: boolean;
  has_recovery_key?: boolean;
  /**
   * Saved narration voice id, or null for "use the default".
   *
   * Deliberately not resolved server-side: null is a real state the Settings UI
   * shows as "Default", so someone who never chose a voice moves with the
   * default if it ever changes, rather than being pinned to today's value.
   */
  tts_voice: string | null;
  /**
   * Skip section labels the heading above already covered, when narrating.
   *
   * Never null — the column has a default, so there is no "unset" state. Only
   * the spoken form is affected; the text on screen and in the download keeps
   * every heading.
   */
  tts_skip_redundant_headings: boolean;
  tts_code_narration_mode?: 'ai' | 'fast';
  tts_engine_mode?: 'kokoro' | 'piper_turbo';
  tts_narration_style?: 'auto' | 'standard' | 'story';
  ai_fast_mode?: boolean;
  ai_fast_mode_tier?: 'B' | 'C' | null;
  created_at: string;
}

export interface Token {
  access_token: string;
  token_type: string;
}

export interface MediaToken {
  media_token: string;
  token_type: string;
  expires_in: number;
}

export interface DuplicateFileExisting {
  id: number;
  original_filename: string;
  size_bytes: number;
  created_at: string;
  status: ProcessingStatus;
}

/**
 * 202 from POST /api/auth/signup. Deliberately carries NO token — one is issued
 * only by verify-email or login. When `otp_required` is false the demo fallback
 * (`AUTH_OTP_ENABLED=false`) is active and the client routes to /login instead
 * of /verify-email.
 */
export interface SignupResponse {
  detail: string;
  email: string;
  otp_required: boolean;
  expires_in: number | null;
  resend_available_in: number | null;
  recovery_key?: string | null;
}

export interface AuthConfigResponse {
  otp_enabled: boolean;
  recovery_key_enabled: boolean;
  desktop_mode: boolean;
}

export interface RecoveryKeyResponse {
  recovery_key: string;
  detail: string;
}

export interface RecoveryResetPasswordResponse {
  detail: string;
  new_recovery_key: string;
}

/**
 * 202 from any "we've sent you a code" endpoint. The two numbers drive the OTP
 * screen's timers — render these, never hard-coded values, since both are
 * backend configuration and the two copies would drift (brief §7.4).
 */
export interface OtpStatusResponse {
  detail: string;
  email: string;
  expires_in: number;
  resend_available_in: number;
}

/* ==========================================================================
   Files — the mixed-content contract (brief §8.2a)
   ========================================================================== */

/** GET /api/files — the library list view. */
export interface FileRead {
  id: number;
  original_filename: string;
  file_type: FileType;
  collection_id?: number | null;
  category: FileCategory;
  mime_type: string;
  size_bytes: number;
  status: ProcessingStatus;
  /**
   * NULL for formats with no page model (DOCX/TXT/EPUB/Markdown) and for
   * standalone images. Omit the segment entirely — never render "0 pages".
   */
  page_count: number | null;
  /** Images written to disk during extraction, so it matches what /process iterates. */
  embedded_image_count: number;
  created_at: string;
}

/** GET /api/files/{id} — extends the list shape. */
export interface FileDetail extends FileRead {
  /** May contain `[Embedded image N: …]` blocks — see lib/utils/parseExtractedText. */
  extracted_text: string | null;
  raw_extracted_text?: string | null;
  summary: string | null;
  explanation: string | null;
  extraction_method: ExtractionMethod | null;
  /**
   * ⚠ Means "the embedded-image pass has been SETTLED", not "images were
   * described". Never read it without also checking the tier — that is what
   * `canEnrichWithImages` exists for.
   */
  embedded_images_described: boolean;
  /** Set by the embedded pass AND by standalone-image / scanned-PDF outcomes. */
  image_analysis_completed_at: string | null;
  full_text_edited_at: string | null;
  summary_generated_at: string | null;
  explanation_generated_at: string | null;
  audio_stale_modes: OutputMode[];
  study_pack_stale: boolean;
  math_notation_warning?: string | null;
  error_message: string | null;
  updated_at: string | null;
}

/** Pre-analysis thumbnail & smart-filter metadata for one extracted image. */
export interface EmbeddedImageInfo {
  index: number;
  name: string;
  url: string;
  width: number | null;
  height: number | null;
  size_bytes: number;
  is_duplicate: boolean;
  is_likely_decorative: boolean;
  filter_reason: string | null;
  default_selected: boolean;
  page?: number | null;
  y_ratio?: number | null;
  before_text?: string | null;
  after_text?: string | null;
  placement?: string | null;
  page_count?: number | null;
}

export interface EmbeddedImagesListResponse {
  file_id: number;
  total: number;
  suggested_count: number;
  images: EmbeddedImageInfo[];
}

/** GET /api/files/{id}/status — status and error ONLY. There is no progress field. */
/**
 * Step progress for a running job (backend §5.14).
 *
 * Present ONLY where the work has genuinely countable units — a long document
 * summarized chunk by chunk, audio synthesized segment by segment. A short
 * document is a single model call, so it reports nothing.
 *
 * `determinate` is the flag that matters: when false, render the indeterminate
 * bar. Never compute a percentage from `current`/`total` without checking it —
 * that is exactly the fake progress this design refuses to show.
 */
export interface JobProgress {
  stage: string;
  current: number;
  total: number;
  determinate: boolean;
  /** Time so far while running; the final duration once `done`. */
  elapsed_seconds: number;
  /** Moving-average estimated remaining seconds on multi-unit jobs. */
  eta_seconds?: number | null;
  /** True once finished, so the UI reports a duration instead of a clock. */
  done: boolean;
  /** True while waiting for an earlier global AI job slot to finish. */
  queued?: boolean;
  queue_position?: number;
  waiting_for?: string | null;
}

export interface FileStatus {
  status: ProcessingStatus;
  error_message: string | null;
  /** Null whenever nothing is tracked — including every single-step job. */
  progress: JobProgress | null;
}

/* ==========================================================================
   Audio
   ========================================================================== */

export interface AudioInfo {
  available: boolean;
  mode: OutputMode | null;
  duration_seconds: number | null;
  format: string | null;
  engine: string | null;
  /**
   * Every mode that has audio, keyed by mode ("full_text" | "summarize" |
   * "explain").
   *
   * Audio used to be one recording per document, so the UI only knew whether a
   * document had *any* audio — which is why generating one mode marked all
   * three "Listen" steps complete. Each mode is now independent, and this is
   * how a screen sees all three without three requests.
   */
  by_mode: Partial<Record<OutputMode, AudioInfo>>;
}

export interface LiveAudioChunkMeta {
  index: number;
  duration_seconds: number;
  start_offset: number;
}

export interface AudioLiveStatus {
  active: boolean;
  job_id: string | null;
  mode: OutputMode;
  total_segments: number;
  completed_segments: number;
  ready_duration_seconds: number;
  chunks: LiveAudioChunkMeta[];
  timings: AudioTimingSpan[];
  done: boolean;
  final_available: boolean;
}

export interface AudioJobResponse {
  status: ProcessingStatus;
  mode: OutputMode;
  error_message: string | null;
}

/* ==========================================================================
   History
   ========================================================================== */

export interface HistoryEntryAudio {
  available: boolean;
  output_mode: OutputMode;
  duration_seconds: number;
}

export interface HistoryDetailAudio extends HistoryEntryAudio {
  format: string;
}

export interface HistoryEntry {
  file_id: number;
  original_filename: string;
  created_at: string;
  status: ProcessingStatus;
  file_type: FileType;
  category: FileCategory;
  /** Presence flags, not content — the list stays lightweight. */
  has_extracted_text: boolean;
  has_summary: boolean;
  has_explanation: boolean;
  audio: HistoryEntryAudio | null;
}

export interface HistoryList {
  items: HistoryEntry[];
  total: number;
  limit: number;
  offset: number;
}

export interface HistoryDetail {
  file_id: number;
  original_filename: string;
  created_at: string;
  updated_at: string | null;
  status: ProcessingStatus;
  file_type: FileType;
  category: FileCategory;
  extracted_text: string | null;
  raw_extracted_text?: string | null;
  summary: string | null;
  explanation: string | null;
  extraction_method: ExtractionMethod | null;
  math_notation_warning?: string | null;
  audio: HistoryDetailAudio | null;
}

/* ==========================================================================
   System & first-run setup
   ========================================================================== */

export interface TierSignals {
  ram_gb: number;
  cpu_cores_physical: number | null;
  cpu_cores_logical: number | null;
  has_avx2: boolean;
  usable_gpu: boolean;
  gpu_name: string | null;
  gpu_vendor?: string | null;
  vram_gb: number | null;
  cuda_driver_major?: number | null;
  cuda_driver_minor?: number | null;
  is_apple_silicon: boolean;
  free_disk_gb: number | null;
}

export interface RuntimeProfile {
  model: string | null;
  mode_label: string;
  num_ctx: number;
  kv_cache_quantized: boolean;
  chunk_chars: number;
  anchor_chars: number;
  study_pack_chars: number;
  diagram_chars: number;
  podcast_chars: number;
  allow_thinking: boolean;
  keep_alive: string;
  num_thread: number | null;
  strict_sequential: boolean;
  gpu_offload: 'full' | 'partial' | 'none';
}

export interface TierInfo {
  tier: Tier;
  recommended_tier?: Tier;
  max_allowed_tier?: Tier;
  recommendation_reason?: string;
  warning?: string | null;
  usable_gpu: boolean;
  is_apple_silicon: boolean;
  /** Weak CPU on the no-GPU path — capable, just slower. */
  cpu_limited: boolean;
  /** True when TIER_OVERRIDE or a non-recommended selection is in force. */
  overridden: boolean;
  signals: TierSignals;
  profile?: RuntimeProfile;
}

/** pending | downloading | done | skipped | failed | cancelled — reported per artifact. */
export type ArtifactStatus =
  | 'pending'
  | 'downloading'
  | 'done'
  | 'skipped'
  | 'failed'
  | 'cancelled';

export interface ArtifactReadiness {
  name: string;
  label: string;
  /** "weights" are downloaded for you; "prerequisite" is reported, never installed. */
  kind: string;
  task: string;
  downloadable: boolean;
  present: boolean;
  approx_size_mb: number;
  /** The exact install command for a prerequisite. Show it; never run it. */
  action: string | null;
}

export interface TierReadiness {
  tier: Tier;
  ready: boolean;
  total_download_mb: number;
  missing_download_mb: number;
  artifacts: ArtifactReadiness[];
}

export interface TierOption {
  tier: Tier;
  /** False for tiers heavier than the hardware memory floor — shown, but blocked. */
  allowed: boolean;
  recommended: boolean;
  total_download_mb: number;
  /** Why it's blocked, in plain language. Render this, don't invent copy. */
  reason: string | null;
  /** Slowness warning when allowed above recommended tier. */
  warning?: string | null;
  requires_acknowledgment?: boolean;
  model_label?: string;
  effective_num_ctx?: number | null;
  profile_mode?: string;
}

export interface FastModeOption {
  tier: 'B' | 'C';
  label: string;
  description: string;
  model: string;
  approx_size_mb: number;
  available: boolean;
  downloading: boolean;
}

export interface FastModeStatus {
  eligible: boolean;
  enabled: boolean;
  available: boolean;
  model: string;
  approx_size_mb: number;
  downloading: boolean;
  active_tier?: Tier;
  selected_tier?: 'B' | 'C' | null;
  options?: FastModeOption[];
}

export interface TtsAccelStatus {
  package_installed: boolean;
  directml_available: boolean;
  providers: string[];
  fp32_installed: boolean;
  fp16_installed: boolean;
  int8_installed?: boolean;
  voices_installed: boolean;
  enabled: boolean;
  precision: 'fp32' | 'fp16' | 'int8';
  use_gpu: boolean;
  active_backend: string;
  downloading: boolean;
  dml_fallback_active?: boolean;
  dml_fallback_reason?: string | null;
  fp32_size_mb?: number;
  fp16_size_mb?: number;
  int8_size_mb?: number;
  cpu_workers?: number;
  hw_runtime_kind?: 'cuda' | 'openvino' | null;
  hw_runtime_label?: string | null;
  hw_runtime_size_mb?: number;
  hw_runtime_installed?: boolean;
  hw_runtime_downloading?: boolean;
  hw_fallback_active?: boolean;
  hw_fallback_reason?: string | null;
}

export interface SetupOverview {
  detected_tier: Tier;
  max_allowed_tier?: Tier | null;
  recommendation_reason?: string | null;
  selected_tier: Tier | null;
  options: TierOption[];
  readiness: TierReadiness;
}

export interface SelectTierResponse {
  selected_tier: Tier;
  detected_tier: Tier;
  readiness: TierReadiness;
}

export interface ArtifactProgress {
  name: string;
  label: string;
  kind: string;
  total_mb: number;
  status: ArtifactStatus;
  error: string | null;
  downloaded_bytes?: number;
  total_bytes?: number;
  percent?: number;
  bytes_per_second?: number;
  eta_seconds?: number | null;
  detail?: string | null;
}

export interface DownloadProgress {
  tier: Tier;
  running: boolean;
  finished: boolean;
  failed: boolean;
  cancelled?: boolean;
  started_at: string | null;
  finished_at: string | null;
  overall_percent?: number;
  downloaded_bytes?: number;
  total_bytes?: number;
  bytes_per_second?: number;
  eta_seconds?: number | null;
  artifacts: ArtifactProgress[];
}

export interface CacheBucketStats {
  entries: number;
  bytes: number;
  max_bytes?: number;
  max_entries?: number;
}

export interface CacheStatsResponse {
  total_bytes: number;
  total_entries: number;
  tts_segments: CacheBucketStats;
  extraction: CacheBucketStats;
  voice_samples: CacheBucketStats;
}

export interface CacheClearResponse {
  cleared_entries: number;
  freed_bytes: number;
  remaining_bytes: number;
}

/* ==========================================================================
   Collections, Telemetry, Read-Along Timings & Study Progress
   ========================================================================== */

export interface DocumentCollection {
  id: number;
  name: string;
  color: string;
  description: string | null;
  file_count: number;
  created_at: string;
}

export interface CollectionCreate {
  name: string;
  color?: string;
  description?: string | null;
}

export interface CollectionUpdate {
  name?: string;
  color?: string;
  description?: string | null;
}

export interface CollectionCitation {
  file_id: number;
  filename: string;
  page_number: number | null;
  snippet: string;
}

export interface CollectionChatResponse {
  answer: string;
  citations: CollectionCitation[];
  model: string;
  doc_count: number;
}

export interface AudioTimingSpan {
  text: string;
  start: number;
  end: number;
}

export interface AudioTimingsResponse {
  file_id: number;
  mode: OutputMode;
  timings: AudioTimingSpan[];
}

export interface StudyPackCardProgress {
  rating: 'again' | 'hard' | 'good' | 'easy';
  interval_days: number;
  ease: number;
  reps: number;
  next_review_at: string;
  updated_at: string;
}

export interface StudyPackQuizProgress {
  selected_index: number;
  is_correct: boolean;
  updated_at: string;
}

export interface StudyPackProgress {
  card_ratings: Record<string, StudyPackCardProgress>;
  quiz_answers: Record<string, StudyPackQuizProgress>;
}

export interface StudyPackProgressUpdate {
  card_index?: number;
  rating?: 'again' | 'hard' | 'good' | 'easy';
  quiz_index?: number;
  selected_index?: number;
  is_correct?: boolean;
  reset_progress?: boolean;
}

export interface ConceptMapResponse {
  mermaid: string;
}

export interface CodeStudyResponse {
  action: 'explain' | 'flowchart';
  explanation: string | null;
  mermaid: string | null;
}

export interface TranscribeResponse {
  text: string;
  engine: string;
}

/* ==========================================================================
   Contact
   ========================================================================== */

export interface ContactCreate {
  name: string;
  email: string;
  subject?: string | null;
  message: string;
  /** Honeypot. Rendered hidden, always submitted empty by a real browser. */
  website?: string | null;
}

/* ==========================================================================
   Derived selectors — the ONLY place the mixed-content rules are computed.
   Screens call these; they never reassemble the conditions themselves.
   ========================================================================== */

/**
 * The REQUIRED path: a standalone image or scanned PDF has no text at all until
 * /process runs. Auto-triggered on upload (brief §8.4, Decision 3).
 */
export const needsImageAnalysis = (f: Pick<FileDetail, 'status'>): boolean =>
  f.status === 'PENDING_OCR';

/**
 * The OPTIONAL path: a document whose embedded images could still be described.
 *
 * `tier` is a parameter, not a field — omitting it is precisely the mistake that
 * would make the UI claim Tier C had analyzed images it never looked at. On
 * Tier C the backend returns 400 here, so this must gate the button too.
 */
export const canEnrichWithImages = (
  f: Pick<FileDetail, 'category' | 'embedded_image_count' | 'embedded_images_described'>,
  tier: Tier | null,
): boolean =>
  f.category === 'DOCUMENT' &&
  f.embedded_image_count > 0 &&
  !f.embedded_images_described &&
  hasLlm(tier);

/**
 * Images exist, aren't described, and this machine can't describe them.
 *
 * The `!embedded_images_described` clause matters: a document analyzed on
 * Tier A and then opened on a machine switched to Tier D still HAS its
 * descriptions, and telling that user the feature is unavailable would
 * contradict the descriptions sitting on screen right below the message.
 */
export const imagesUnavailableOnTier = (
  f: Pick<FileDetail, 'category' | 'embedded_image_count' | 'embedded_images_described'>,
  tier: Tier | null,
): boolean =>
  f.category === 'DOCUMENT' &&
  f.embedded_image_count > 0 &&
  !f.embedded_images_described &&
  (tier === 'D' || tier === 'BELOW_MIN');

/**
 * True once images have genuinely been described — safe for the 🟢 badge.
 *
 * No tier check, and that is deliberate. The flag used to be settable on Tier C
 * with nothing described, which is why earlier drafts of this guarded on tier —
 * but the backend now REJECTS the embedded pass on Tier C (400) instead of
 * running a no-op, so the flag can only be set by a pass that actually
 * described something. Reading tier here would now under-claim instead of
 * over-claiming: it would deny image content that is demonstrably present.
 */
export const includesImageContent = (
  f: Pick<FileDetail, 'embedded_image_count' | 'embedded_images_described'>,
): boolean => f.embedded_image_count > 0 && f.embedded_images_described;

/**
 * The file produced no readable content. `extraction_method === 'NONE'` is the
 * machine-readable signal — the sentinel text in `extracted_text` is a STATUS,
 * not content, and rendering it as document body would show the user a message
 * as though their file had said it.
 */
export const isEmptyResult = (
  f: Pick<FileDetail, 'extraction_method'>,
): boolean => f.extraction_method === 'NONE';

/**
 * The image pass is running, as opposed to the initial extraction. `EXTRACTING`
 * is shared by both; the record already having text is what separates them.
 */
export const isImagePassRunning = (
  f: Pick<FileDetail, 'status' | 'extracted_text'>,
): boolean => f.status === 'EXTRACTING' && f.extracted_text !== null;

/**
 * A text job (Summarize, Explain, or a refinement) is in flight.
 *
 * All three reuse `SUMMARIZING` — the backend deliberately added no new status for
 * refinement — so one check covers them, and the backend would 409 a second
 * request anyway.
 */
export const isTextJobRunning = (f: Pick<FileDetail, 'status'>): boolean =>
  f.status === 'SUMMARIZING';

/** Non-terminal statuses keep the poller alive. */
export const isTerminalStatus = (status: ProcessingStatus): boolean =>
  status === 'EXTRACTED' || status === 'COMPLETED' || status === 'FAILED';

/**
 * The image pass REWRITES `extracted_text`, so an output generated beforehand
 * describes a document the user is no longer looking at. Both stamps are null
 * until their event happens, so a fresh upload is never flagged.
 */
export type StaleReason = 'image_pass' | 'source_edited';

function computeStaleReason(
  generatedAt: string | null,
  imageAnalyzedAt: string | null,
  fullTextEditedAt?: string | null,
): StaleReason | null {
  if (!generatedAt) return null;
  const genMs = new Date(generatedAt).getTime();
  if (Number.isNaN(genMs)) return null;
  const editedMs = fullTextEditedAt ? new Date(fullTextEditedAt).getTime() : NaN;
  const imgMs = imageAnalyzedAt ? new Date(imageAnalyzedAt).getTime() : NaN;
  const editedStale = !Number.isNaN(editedMs) && genMs < editedMs;
  const imgStale = !Number.isNaN(imgMs) && genMs < imgMs;
  if (editedStale && imgStale) {
    return editedMs >= imgMs ? 'source_edited' : 'image_pass';
  }
  if (editedStale) return 'source_edited';
  if (imgStale) return 'image_pass';
  return null;
}

export const summaryStaleReason = (
  f: Pick<FileDetail, 'summary_generated_at' | 'image_analysis_completed_at'> & {
    full_text_edited_at?: string | null;
  },
): StaleReason | null =>
  computeStaleReason(
    f.summary_generated_at,
    f.image_analysis_completed_at,
    f.full_text_edited_at,
  );

export const explanationStaleReason = (
  f: Pick<FileDetail, 'explanation_generated_at' | 'image_analysis_completed_at'> & {
    full_text_edited_at?: string | null;
  },
): StaleReason | null =>
  computeStaleReason(
    f.explanation_generated_at,
    f.image_analysis_completed_at,
    f.full_text_edited_at,
  );

export const isSummaryStale = (
  f: Pick<FileDetail, 'summary_generated_at' | 'image_analysis_completed_at'> & {
    full_text_edited_at?: string | null;
  },
): boolean => summaryStaleReason(f) !== null;

export const isExplanationStale = (
  f: Pick<FileDetail, 'explanation_generated_at' | 'image_analysis_completed_at'> & {
    full_text_edited_at?: string | null;
  },
): boolean => explanationStaleReason(f) !== null;

/** Explain needs an instruction-following LLM, which Tier D / BELOW_MIN cannot run. */
export const canExplain = (tier: Tier | null): boolean => hasLlm(tier);

/* ==========================================================================
   Refinement conversation (backend §12.9)
   ========================================================================== */

/** Only the two generated outputs can be refined — full text is the raw source. */
export type RefinableMode = Extract<OutputMode, 'summarize' | 'explain'>;

export const isRefinableMode = (mode: OutputMode): mode is RefinableMode =>
  mode === 'summarize' || mode === 'explain';

/**
 * One exchange in a thread.
 *
 * `instruction` is null when nobody typed anything: the baseline (turn 0, the
 * output as first generated) and restores. `restored_from_turn_index`
 * distinguishes those two cases and names the version that was re-instated.
 */
export interface RefinementTurn {
  id: number;
  turn_index: number;
  instruction: string | null;
  restored_from_turn_index: number | null;
  result: string;
  created_at: string;
}

/**
 * A whole conversation for one (file, mode) pair.
 *
 * `available` is false on tiers with no instruction-following model, with
 * `reason` carrying the message to show — so the composer can be disabled with an
 * explanation instead of the user discovering it on submit.
 */
export interface RefinementThread {
  file_id: number;
  mode: OutputMode;
  available: boolean;
  reason: string | null;
  turns: RefinementTurn[];
  current: string | null;
}

export interface RewriteSelectionRequest {
  mode: OutputMode;
  selection: string;
  instruction: string;
  context_before?: string | null;
  context_after?: string | null;
}

export interface RewriteSelectionResponse {
  rewritten: string;
}

/** Refining needs the same instruction-following model as Explain. */
export const canRefine = (tier: Tier | null): boolean => canExplain(tier);

/* ==========================================================================
   Custom Pronunciation Lexicon & Study Margin Notes
   ========================================================================== */

export interface PronunciationRule {
  term: string;
  spoken: string;
}

export interface PronunciationLexiconResponse {
  entries: PronunciationRule[];
  defaults_count: number;
}

export interface PronunciationLexiconUpdate {
  entries: PronunciationRule[];
}

export interface PronunciationPreviewRequest {
  text: string;
  entries?: PronunciationRule[] | null;
}

export interface PronunciationPreviewResponse {
  original: string;
  spoken: string;
}

export type NoteColor = 'sunny' | 'blue' | 'mint' | 'coral';

export interface StudyNote {
  id: string;
  mode: OutputMode;
  quote: string;
  note: string;
  color: NoteColor;
  block_line: number | null;
  created_at: string;
  updated_at: string;
}

export interface StudyNoteCreate {
  mode: OutputMode;
  quote?: string;
  note?: string;
  color?: NoteColor;
  block_line?: number | null;
}

export interface StudyNoteUpdate {
  note?: string;
  color?: NoteColor;
}

export interface StudyNotesListResponse {
  file_id: number;
  notes: StudyNote[];
}

export interface AudioBookmarkExportItem {
  mode: string;
  time_label: string;
  label: string;
}

export interface StudyNotesExportRequest {
  include_bookmarks?: boolean;
  include_highlights_only?: boolean;
  bookmarks?: AudioBookmarkExportItem[];
}
