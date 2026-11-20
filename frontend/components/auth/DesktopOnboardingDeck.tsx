'use client';

/**
 * 3-Slide Interactive Desktop Onboarding Presentation (`(auth)/login` initial view).
 *
 * Introduces VoxMind's core capabilities with live interactive previews before
 * presenting the gateway to Sign In or Create Local Profile:
 *   - Slide 1: Interactive 4-quadrant discovery canvas (Study, Summary & Explain, Audio, OCR)
 *   - Slide 2: Elaborate Tier A / B / C pipeline breakdown with live hardware detection
 *   - Slide 3: Sign In / Create Local Profile + full workspace capabilities overview
 */

import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Code2,
  Command,
  Cpu,
  Eye,
  FileText,
  FolderOpen,
  Layers,
  Pencil,
  Sparkles,
  UserPlus,
  Volume2,
  X,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

import { Avatar } from '@/components/layout/Avatar';
import { MagneticWrap } from '@/components/marketing/MagneticWrap';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Card';
import { KineticHeadline } from '@/components/ui/KineticText';
import { SpotlightCard, useMotionDisabled } from '@/components/ui/Motion';
import { HeroXRayShowcase } from '@/components/visuals/HeroXRayShowcase';
import { api, tokenStore } from '@/lib/api/client';
import type { LocalProfile } from '@/lib/stores/localProfiles';
import { cn } from '@/lib/utils/cn';
import {
  detectClientHardware,
  type DetectedHardware,
} from '@/lib/utils/hardwareDetect';
import type { TierInfo } from '@/types/api';

interface DesktopOnboardingDeckProps {
  profiles: LocalProfile[];
  onSelectProfile: (profile: LocalProfile) => void;
  onForgetProfile: (email: string) => void;
  onOpenLogin: () => void;
  onOpenSignup: () => void;
}

const SLIDE_COUNT = [0, 1, 2] as const;
type SlideIndex = (typeof SLIDE_COUNT)[number];

type TierKey = 'A' | 'B' | 'C';

interface TierSpec {
  badge: string;
  shortLabel: string;
  title: string;
  subtitle: string;
  workloadNote: string;
  tone: 'mint' | 'blue' | 'amber';
  hardwareTarget: string;
  llm: string;
  vision: string;
  codeNarration: string;
  tts: string;
  ocr: string;
}

const HARDWARE_TIERS: Record<TierKey, TierSpec> = {
  A: {
    badge: 'Tier A · High-End GPU',
    shortLabel: 'Tier A',
    title: 'Full Multimodal Acceleration',
    subtitle: 'Dedicated GPU (12–16 GB+ VRAM)',
    workloadNote: 'Best for dense research papers, diagrams & heavy PDFs',
    tone: 'mint',
    hardwareTarget: 'NVIDIA RTX 3060 / 4060 / 5060 Ti (12–16 GB+ VRAM)',
    llm: 'Gemma 3 12B · Full 32K chapter summaries & deep explanations',
    vision: 'Multimodal Vision AI · Rich chart, diagram & figure narration',
    codeNarration: 'Local Gemma study summaries (cached by SHA-256 hash)',
    tts: 'Kokoro GPU / Chatterbox high-fidelity natural neural voices',
    ocr: 'RapidOCR layout recovery + Vision AI fallback on degraded scans',
  },
  B: {
    badge: 'Tier B · Mid-Range',
    shortLabel: 'Tier B',
    title: 'Balanced Local Intelligence',
    subtitle: 'Mid-tier GPU (4–8 GB VRAM) or 16 GB+ RAM',
    workloadNote: 'Ideal for everyday lectures, slides & multi-page study notes',
    tone: 'blue',
    hardwareTarget: '4–8 GB Dedicated GPU or 16 GB+ Unified RAM laptop',
    llm: 'Gemma 3B / Qwen 4B · Crisp 16K context study summaries',
    vision: 'Moondream local vision · Concise inline diagram descriptions',
    codeNarration: 'Lightweight local LLM 1–2 sentence code walkthroughs',
    tts: 'Kokoro natural neural voice engine with instant read-along sync',
    ocr: 'RapidOCR fast local multi-column text & table reconstruction',
  },
  C: {
    badge: 'Tier C · Lightweight CPU',
    shortLabel: 'Tier C',
    title: 'Fast Essentials on Any PC',
    subtitle: 'Integrated graphics or CPU-only laptops (8 GB RAM)',
    workloadNote: 'Zero GPU required — instant predictable CPU performance',
    tone: 'amber',
    hardwareTarget: 'CPU-only desktops & student laptops (8 GB+ system RAM)',
    llm: 'Deterministic extractive key-sentence condensation (zero stall)',
    vision: 'Clean alt-text & caption recovery without heavy VLM weights',
    codeNarration: 'Deterministic spoken skip cue & auto-muted raw code blocks',
    tts: 'Lightweight neural / Piper CPU voice for smooth continuous playback',
    ocr: 'Full RapidOCR PDF & image extraction built in on every machine',
  },
};

const WORKSPACE_EXTRAS = [
  {
    icon: BookOpen,
    title: 'Bionic Reading & Word Sync',
    desc: 'Fixation bolding paired with live sentence & word playback highlighting.',
  },
  {
    icon: Pencil,
    title: 'In-Place Rich Editor & DOCX',
    desc: 'Edit extracted Markdown sections live and export formatted Word files.',
  },
  {
    icon: FileText,
    title: '13+ Document & Image Formats',
    desc: 'PDF, DOCX, PPTX, XLSX, EPUB, TXT, MD, CSV, RTF, and scanned images.',
  },
  {
    icon: Code2,
    title: 'Spoken Code & Diagram Vision',
    desc: 'Replaces noisy code syntax and silent diagrams with clear explanations.',
  },
  {
    icon: Command,
    title: 'Command Palette (Ctrl+K)',
    desc: 'Jump across files, search notes, and toggle narration controls by keyboard.',
  },
  {
    icon: FolderOpen,
    title: 'Folders, Bookmarks & History',
    desc: 'Organize courses neatly and resume audio right where you paused.',
  },
] as const;

export function DesktopOnboardingDeck({
  profiles,
  onSelectProfile,
  onForgetProfile,
  onOpenLogin,
  onOpenSignup,
}: DesktopOnboardingDeckProps) {
  const [slideIndex, setSlideIndex] = useState<SlideIndex>(0);
  const disabled = useMotionDisabled();

  // Hardware Tier comparison + live hardware detection
  const [selectedTier, setSelectedTier] = useState<TierKey | null>(null);
  const [detectedHardware, setDetectedHardware] = useState<DetectedHardware | null>(
    null,
  );

  // Detect local hardware on mount (WebGL renderer + optional backend /api/system/tier).
  useEffect(() => {
    let active = true;
    const raf = window.requestAnimationFrame(() => {
      if (!active) return;
      setDetectedHardware(detectClientHardware());
    });

    if (tokenStore.get()) {
      api
        .get<TierInfo>('/api/system/tier', { skipUnauthorizedHandler: true })
        .then((info) => {
          if (!active) return;
          if (info.tier !== 'A' && info.tier !== 'B' && info.tier !== 'C') return;
          const parts: string[] = [];
          if (info.signals.gpu_name) {
            parts.push(
              info.signals.vram_gb
                ? `${info.signals.gpu_name} (${info.signals.vram_gb} GB VRAM)`
                : info.signals.gpu_name,
            );
          } else if (info.signals.ram_gb) {
            parts.push(`${info.signals.ram_gb} GB RAM`);
          }
          setDetectedHardware({
            tier: info.tier,
            gpuLabel: info.signals.gpu_name,
            ramGb: info.signals.ram_gb,
            vramGb: info.signals.vram_gb,
            source: 'backend',
            summary: parts.join(' · ') || `Tier ${info.tier} verified`,
          });
        })
        .catch(() => {
          /* unauthenticated or backend still warming up — WebGL classification stands */
        });
    }

    return () => {
      active = false;
      window.cancelAnimationFrame(raf);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowRight') {
        setSlideIndex((prev) => (prev < 2 ? ((prev + 1) as SlideIndex) : prev));
      } else if (e.key === 'ArrowLeft') {
        setSlideIndex((prev) => (prev > 0 ? ((prev - 1) as SlideIndex) : prev));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const activeTier: TierKey = selectedTier ?? detectedHardware?.tier ?? 'A';
  const tierSpec = HARDWARE_TIERS[activeTier];

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      {/* Minimal top-right Skip action (no spoiler tabs) */}
      <div className="flex min-h-[34px] items-center justify-end">
        {slideIndex < 2 && (
          <button
            type="button"
            onClick={onOpenLogin}
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card/85 px-3.5 py-1.5 text-caption font-semibold text-muted transition-colors hover:border-blue/45 hover:text-blue-ink"
          >
            Skip to sign in
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Active Slide Content Stage */}
      <AnimatePresence mode="wait">
        <motion.div
          key={slideIndex}
          initial={disabled ? { opacity: 1 } : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={disabled ? { opacity: 1 } : { opacity: 0, y: -10 }}
          transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
          className="w-full"
        >
          {slideIndex === 0 && (
            <div className="space-y-4">
              <div className="text-center">
                <KineticHeadline
                  lines={[
                    'Drop any file.',
                    'Uncover what\u2019s hidden inside.',
                  ]}
                  className="font-display text-[1.9rem] font-extrabold leading-[1.08] tracking-[-0.02em] text-ink sm:text-[2.45rem]"
                />
                <p className="mx-auto mt-2.5 max-w-[64ch] text-body text-muted">
                  Move your cursor over the 4 cards below to see how VoxMind
                  solves Study, Summary &amp; Explanation, Audio, and OCR right
                  on your device.
                </p>
              </div>
              <HeroXRayShowcase />
            </div>
          )}

          {slideIndex === 1 && (
            <div className="space-y-4">
              <div className="text-center">
                <KineticHeadline
                  lines={[
                    'Adapts to your hardware.',
                    'Three tiers of local intelligence.',
                  ]}
                  className="font-display text-[1.9rem] font-extrabold leading-[1.08] tracking-[-0.02em] text-ink sm:text-[2.45rem]"
                />
                <p className="mx-auto mt-2.5 max-w-[66ch] text-body text-muted">
                  VoxMind inspects your GPU, VRAM, and system RAM on launch to
                  configure the fastest offline AI pipeline. Select Tier A, B,
                  or C below to explore every stage.
                </p>
              </div>

              {/* Interactive 3-Column Tier Selector Cards */}
              <div className="grid gap-3 md:grid-cols-3">
                {(['A', 'B', 'C'] as TierKey[]).map((key) => {
                  const spec = HARDWARE_TIERS[key];
                  const active = activeTier === key;
                  const isDetected = detectedHardware?.tier === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSelectedTier(key)}
                      aria-pressed={active}
                      className={cn(
                        'flex flex-col justify-between rounded-xl border-[1.5px] p-4 text-left transition-all',
                        active
                          ? 'border-blue bg-card shadow-card ring-2 ring-blue/15'
                          : 'border-line bg-card/75 hover:border-blue/40 hover:bg-card',
                      )}
                    >
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <Chip tone={spec.tone}>{spec.badge}</Chip>
                          {isDetected && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-mint-wash px-2 py-0.5 text-[10px] font-bold text-mint-ink">
                              <span
                                className="size-1.5 animate-pulse rounded-full bg-mint"
                                aria-hidden="true"
                              />
                              Detected on this PC
                            </span>
                          )}
                        </div>
                        <h3 className="mt-2.5 font-display text-label font-bold text-ink">
                          {spec.title}
                        </h3>
                        <p className="mt-1 text-caption text-muted">
                          {spec.subtitle}
                        </p>
                      </div>
                      <span
                        className={cn(
                          'mt-3 text-[11px] font-semibold',
                          active ? 'text-blue-ink' : 'text-muted',
                        )}
                      >
                        {active ? 'Inspecting pipeline below' : 'Inspect tier specs ->'}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Elaborate 6-Stage Selected Tier Breakdown */}
              <SpotlightCard
                tone={tierSpec.tone}
                className="rounded-xl bg-card p-5 sm:p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Chip tone={tierSpec.tone}>{tierSpec.badge}</Chip>
                    <h3 className="font-display text-h2 font-bold text-ink">
                      {tierSpec.title}
                    </h3>
                    {detectedHardware?.tier === activeTier && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-mint/45 bg-mint-wash px-2.5 py-0.5 text-[11px] font-semibold text-mint-ink">
                        <span
                          className="size-1.5 rounded-full bg-mint"
                          aria-hidden="true"
                        />
                        Detected on this PC · {detectedHardware.summary}
                      </span>
                    )}
                  </div>
                  <span className="text-caption font-medium text-muted">
                    {tierSpec.workloadNote}
                  </span>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <SpecTile
                    icon={<Cpu className="size-3.5 text-blue-ink" aria-hidden="true" />}
                    label="Hardware Target & Memory"
                    value={tierSpec.hardwareTarget}
                  />
                  <SpecTile
                    icon={<Sparkles className="size-3.5 text-blue-ink" aria-hidden="true" />}
                    label="Reasoning & Summarization"
                    value={tierSpec.llm}
                  />
                  <SpecTile
                    icon={<Eye className="size-3.5 text-blue-ink" aria-hidden="true" />}
                    label="Diagram & Figure Vision"
                    value={tierSpec.vision}
                  />
                  <SpecTile
                    icon={<Code2 className="size-3.5 text-blue-ink" aria-hidden="true" />}
                    label="Code Block Narration"
                    value={tierSpec.codeNarration}
                  />
                  <SpecTile
                    icon={<Volume2 className="size-3.5 text-blue-ink" aria-hidden="true" />}
                    label="Neural Speech Engine"
                    value={tierSpec.tts}
                  />
                  <SpecTile
                    icon={<FileText className="size-3.5 text-blue-ink" aria-hidden="true" />}
                    label="Scanned PDFs & OCR"
                    value={tierSpec.ocr}
                  />
                </div>
              </SpotlightCard>
            </div>
          )}

          {slideIndex === 2 && (
            <div className="space-y-4">
              <div className="text-center">
                <KineticHeadline
                  lines={['Ready when you are.']}
                  className="font-display text-[1.95rem] font-extrabold leading-[1.08] tracking-[-0.02em] text-ink sm:text-[2.45rem]"
                />
                <p className="mx-auto mt-2 max-w-[60ch] text-body text-muted">
                  Pick a saved profile on this device, sign in, or create a new
                  local profile to enter your full workspace.
                </p>
              </div>

              {profiles.length > 0 && (
                <SpotlightCard tone="blue" className="rounded-xl bg-card p-4">
                  <p className="mb-2.5 text-caption font-bold uppercase tracking-wide text-muted">
                    Saved profiles on this device
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {profiles.map((profile) => (
                      <div
                        key={profile.email}
                        className="flex items-center gap-2.5 rounded-lg border-[1.5px] border-line bg-paper-alt p-2.5 transition-colors hover:border-blue/50 hover:bg-card"
                      >
                        <button
                          type="button"
                          onClick={() => onSelectProfile(profile)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <Avatar
                            name={profile.name}
                            userId={profile.id}
                            size="sm"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-display text-label font-bold text-ink">
                              {profile.name}
                            </p>
                            <p className="truncate text-[11px] text-muted">
                              {profile.email}
                            </p>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => onForgetProfile(profile.email)}
                          aria-label={`Remove ${profile.name} from saved profiles`}
                          title="Forget profile"
                          className="rounded p-1 text-muted/70 transition-colors hover:bg-paper hover:text-coral-ink"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                </SpotlightCard>
              )}

              <div className="grid gap-4 md:grid-cols-2">
                <SpotlightCard
                  tone="blue"
                  className="flex flex-col justify-between gap-4 rounded-xl bg-card p-5 sm:p-6"
                >
                  <div>
                    <span className="flex size-10 items-center justify-center rounded-xl bg-blue-wash text-blue-ink">
                      <Layers className="size-5" aria-hidden="true" />
                    </span>
                    <h3 className="mt-3 font-display text-h2 font-bold text-ink">
                      Sign in to Workspace
                    </h3>
                    <p className="mt-1 text-body text-muted">
                      Already have a profile on this computer? Open your study
                      library, audio bookmarks, and folders.
                    </p>
                  </div>
                  <MagneticWrap className="w-full" strength={0.2} maxOffset={7}>
                    <Button
                      type="button"
                      size="lg"
                      fullWidth
                      onClick={onOpenLogin}
                      trailingIcon={<ArrowRight className="size-4" aria-hidden="true" />}
                    >
                      Sign in to Workspace
                    </Button>
                  </MagneticWrap>
                </SpotlightCard>

                <SpotlightCard
                  tone="mint"
                  className="flex flex-col justify-between gap-4 rounded-xl bg-card p-5 sm:p-6"
                >
                  <div>
                    <span className="flex size-10 items-center justify-center rounded-xl bg-mint-wash text-mint-ink">
                      <UserPlus className="size-5" aria-hidden="true" />
                    </span>
                    <h3 className="mt-3 font-display text-h2 font-bold text-ink">
                      Create Local Profile
                    </h3>
                    <p className="mt-1 text-body text-muted">
                      First time here? Set up your local profile in seconds and
                      drop in your first document right away.
                    </p>
                  </div>
                  <MagneticWrap className="w-full" strength={0.2} maxOffset={7}>
                    <Button
                      type="button"
                      size="lg"
                      variant="secondary"
                      fullWidth
                      onClick={onOpenSignup}
                      trailingIcon={<Sparkles className="size-4 text-blue-ink" aria-hidden="true" />}
                    >
                      Create Local Profile
                    </Button>
                  </MagneticWrap>
                </SpotlightCard>
              </div>

              {/* Much More Inside Your Workspace Overview */}
              <div className="rounded-xl border-[1.5px] border-line bg-card/90 p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Chip tone="blue">
                      <Sparkles className="size-3" aria-hidden="true" />
                      And much more inside
                    </Chip>
                    <p className="text-caption font-semibold text-ink">
                      These first 2 slides are only a preview of your workspace.
                    </p>
                  </div>
                  <span className="text-[11px] font-medium text-muted">
                    100% local &amp; private on your device
                  </span>
                </div>

                <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {WORKSPACE_EXTRAS.map((extra) => {
                    const Icon = extra.icon;
                    return (
                      <div
                        key={extra.title}
                        className="rounded-lg border border-line bg-paper-alt px-3 py-2.5"
                      >
                        <p className="flex items-center gap-1.5 font-display text-caption font-bold text-ink">
                          <Icon
                            className="size-3.5 shrink-0 text-blue-ink"
                            aria-hidden="true"
                          />
                          {extra.title}
                        </p>
                        <p className="mt-1 text-[11px] leading-snug text-muted">
                          {extra.desc}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </motion.div>
      </AnimatePresence>

      {/* Bottom Slide Navigation Footer */}
      <div className="flex items-center justify-between gap-4 border-t-[1.5px] border-line/80 pt-4">
        <MagneticWrap strength={0.2} maxOffset={6}>
          <button
            type="button"
            aria-label="Previous slide"
            disabled={slideIndex === 0}
            tabIndex={slideIndex === 0 ? -1 : 0}
            aria-hidden={slideIndex === 0 || undefined}
            onClick={() =>
              setSlideIndex((prev) =>
                prev > 0 ? ((prev - 1) as SlideIndex) : prev,
              )
            }
            className={cn(
              'flex size-11 items-center justify-center rounded-full border-[1.5px] border-line bg-card text-ink shadow-xs transition-colors hover:border-blue/45 hover:text-blue-ink',
              slideIndex === 0 && 'invisible pointer-events-none',
            )}
          >
            <ArrowLeft className="size-5" aria-hidden="true" />
          </button>
        </MagneticWrap>

        <div
          role="tablist"
          aria-label="Slide progress"
          className="flex items-center gap-2"
        >
          {SLIDE_COUNT.map((dotIdx) => {
            const active = slideIndex === dotIdx;
            return (
              <button
                key={dotIdx}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={`Slide ${dotIdx + 1}`}
                onClick={() => setSlideIndex(dotIdx)}
                className={cn(
                  'h-2 rounded-full transition-all duration-200',
                  active ? 'w-6 bg-blue' : 'w-2 bg-line hover:bg-muted/60',
                )}
              />
            );
          })}
        </div>

        <MagneticWrap strength={0.2} maxOffset={6}>
          <button
            type="button"
            aria-label="Next slide"
            disabled={slideIndex === 2}
            tabIndex={slideIndex === 2 ? -1 : 0}
            aria-hidden={slideIndex === 2 || undefined}
            onClick={() =>
              setSlideIndex((prev) =>
                prev < 2 ? ((prev + 1) as SlideIndex) : prev,
              )
            }
            className={cn(
              'flex size-11 items-center justify-center rounded-full bg-blue text-white shadow-xs transition-colors hover:bg-blue-ink',
              slideIndex === 2 && 'invisible pointer-events-none',
            )}
          >
            <ArrowRight className="size-5" aria-hidden="true" />
          </button>
        </MagneticWrap>
      </div>
    </div>
  );
}

function SpecTile({
  icon,
  label,
  value,
}: {
  icon: ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-lg border border-line bg-paper-alt px-3 py-2.5">
      <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-muted">
        {icon}
        {label}
      </p>
      <p className="mt-1 text-caption font-semibold text-ink">{value}</p>
    </div>
  );
}
