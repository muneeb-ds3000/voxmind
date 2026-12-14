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
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

import { MagneticWrap } from '@/components/marketing/MagneticWrap';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Card';
import { KineticHeadline } from '@/components/ui/KineticText';
import { SpotlightCard, useMotionDisabled } from '@/components/ui/Motion';
import { HeroXRayShowcase } from '@/components/visuals/HeroXRayShowcase';
import { api, tokenStore } from '@/lib/api/client';
import { cn } from '@/lib/utils/cn';
import {
  detectClientHardware,
  type DetectedHardware,
} from '@/lib/utils/hardwareDetect';
import type { TierInfo } from '@/types/api';

interface DesktopOnboardingDeckProps {
  initialSlide?: SlideIndex;
  onOpenLogin: () => void;
  onOpenSignup: () => void;
}

const SLIDE_COUNT = [0, 1, 2] as const;
type SlideIndex = (typeof SLIDE_COUNT)[number];

type TierKey = 'A' | 'B' | 'C' | 'D';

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
    badge: 'Tier A · High-End (12–16 GB+ VRAM)',
    shortLabel: 'Tier A',
    title: 'Full Multimodal Intelligence',
    subtitle: '12–16 GB+ dedicated GPU (or Apple Silicon 24 GB+)',
    workloadNote: 'Best for dense research papers, diagrams & heavy PDFs',
    tone: 'mint',
    hardwareTarget: '16 GB+ RAM & NVIDIA / AMD / Intel Arc GPU (12–16 GB+ VRAM)',
    llm: 'Gemma 4 12B · Adaptive 12K–32K context summaries & deep explanations',
    vision: 'Gemma 4 Multimodal Vision · Rich chart, diagram & figure narration',
    codeNarration: 'Local Gemma study summaries (cached by SHA-256 hash)',
    tts: 'Kokoro-82M neural voices + Whisper Base.en captions',
    ocr: 'RapidOCR layout recovery + multimodal figure fallback on scans',
  },
  B: {
    badge: 'Tier B · Balanced (6–8 GB VRAM or 12–16 GB CPU)',
    shortLabel: 'Tier B',
    title: 'Balanced Local Intelligence',
    subtitle: '6–8 GB+ GPU or 12–16 GB+ quad-core AVX2 CPU',
    workloadNote: 'Ideal for everyday lectures, slides & fast laptop study sessions',
    tone: 'blue',
    hardwareTarget: '12–16 GB RAM CPU-paced laptop or 6–8 GB+ VRAM GPU',
    llm: 'Qwen 3.5 4B · Adaptive 8K–16K context study summaries & explanations',
    vision: 'Qwen 3.5 local vision · Concise inline diagram descriptions',
    codeNarration: 'Lightweight local LLM 1–2 sentence code walkthroughs',
    tts: 'Kokoro-82M natural neural voices + Whisper Base.en captions',
    ocr: 'RapidOCR fast local multi-column text & table reconstruction',
  },
  C: {
    badge: 'Tier C · Compact AI (8 GB RAM or 4 GB VRAM)',
    shortLabel: 'Tier C',
    title: 'Compact Local Intelligence',
    subtitle: '8 GB quad-core laptops or 4 GB VRAM GPUs',
    workloadNote: 'Fast, low-memory local AI + Study tools without disk swapping',
    tone: 'blue',
    hardwareTarget: '8 GB RAM quad-core AVX2 laptop or 4 GB+ VRAM GPU',
    llm: 'Qwen 3.5 2B (Q4) · Tuned 4K–8K context summaries, Q&A & Study tools',
    vision: 'Qwen 3.5 2B vision · Fast image & diagram descriptions',
    codeNarration: 'Compact local LLM 1–2 sentence code walkthroughs',
    tts: 'Kokoro-82M neural voices + Whisper Base.en captions',
    ocr: 'RapidOCR PDF & image extraction built in on every machine',
  },
  D: {
    badge: 'Tier D · Lightweight CPU (4 GB+ RAM)',
    shortLabel: 'Tier D',
    title: 'Fast Essentials on Any PC',
    subtitle: '4 GB+ system RAM · Zero LLM weight downloads',
    workloadNote: 'Instant predictable CPU performance on compact devices',
    tone: 'amber',
    hardwareTarget: 'Lightweight laptops & desktops (4 GB+ RAM or dual-core CPU)',
    llm: 'sumy + NLTK extractive key-sentence condensation (zero stall)',
    vision: 'Clean alt-text & caption recovery without heavy VLM weights',
    codeNarration: 'Deterministic spoken skip cue & auto-muted raw code blocks',
    tts: 'Lightweight Kokoro CPU / OS voice + Whisper Base.en captions',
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
  initialSlide = 0,
  onOpenLogin,
  onOpenSignup,
}: DesktopOnboardingDeckProps) {
  const [slideIndex, setSlideIndex] = useState<SlideIndex>(initialSlide);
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
          if (info.tier !== 'A' && info.tier !== 'B' && info.tier !== 'C' && info.tier !== 'D') return;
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
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-3 lg:gap-4 [@media(max-height:860px)]:gap-2.5 2xl:max-w-[1560px]">
      {/* Minimal top utility row: quiet step indicator + Skip action */}
      {slideIndex < 2 && (
        <div className="flex items-center justify-between gap-3">
          <span className="rounded-full border border-line/80 bg-card/70 px-3 py-1 text-[11px] font-semibold text-muted">
            Step {slideIndex + 1} of 3
          </span>
          <button
            type="button"
            onClick={onOpenLogin}
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card/85 px-4 py-1.5 text-label font-semibold text-muted transition-colors hover:border-blue/45 hover:text-blue-ink"
          >
            Skip to sign in
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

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
            <div className="space-y-3 lg:space-y-4 [@media(max-height:860px)]:space-y-2.5">
              <div className="text-center">
                <KineticHeadline
                  lines={[
                    'Drop any file.',
                    'Uncover what\u2019s hidden inside.',
                  ]}
                  className="font-display text-[1.85rem] font-extrabold leading-[1.06] tracking-[-0.02em] text-ink sm:text-[2.25rem] lg:text-[2.7rem] xl:text-[3rem] [@media(max-height:860px)]:text-[2rem] [@media(max-height:740px)]:text-[1.7rem]"
                />
                <p className="mx-auto mt-1.5 max-w-[74ch] text-label text-muted lg:text-body [@media(max-height:860px)]:text-label">
                  Move your cursor over the 4 cards below to see how VoxMind
                  solves Study, Summary &amp; Explanation, Audio, and OCR right
                  on your device.
                </p>
              </div>
              <HeroXRayShowcase />
            </div>
          )}

          {slideIndex === 1 && (
            <div className="space-y-3 lg:space-y-3.5 [@media(max-height:860px)]:space-y-2.5">
              <div className="text-center">
                <KineticHeadline
                  lines={[
                    'Adapts to your hardware.',
                    'Four tiers of local intelligence.',
                  ]}
                  className="font-display text-[1.8rem] font-extrabold leading-[1.06] tracking-[-0.02em] text-ink sm:text-[2.15rem] lg:text-[2.5rem] xl:text-[2.75rem] [@media(max-height:880px)]:text-[1.95rem] [@media(max-height:740px)]:text-[1.65rem]"
                />
                <p className="mx-auto mt-1.5 max-w-[74ch] text-label text-muted lg:text-[0.95rem] [@media(max-height:860px)]:mt-1 [@media(max-height:860px)]:text-caption">
                  VoxMind inspects your GPU, VRAM, CPU cores, and system RAM on launch to
                  configure the fastest offline AI pipeline. Select Tier A, B, C,
                  or D below to explore every stage.
                </p>
              </div>

              {/* Interactive 4-Column Tier Selector Cards */}
              <div className="grid gap-2.5 md:grid-cols-2 xl:grid-cols-4 lg:gap-3">
                {(['A', 'B', 'C', 'D'] as TierKey[]).map((key) => {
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
                        'flex flex-col justify-between rounded-2xl border-[1.5px] p-3.5 text-left transition-all lg:p-4 [@media(max-height:860px)]:p-3',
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
                        <h3 className="mt-2 font-display text-label font-bold text-ink lg:text-body">
                          {spec.title}
                        </h3>
                        <p className="mt-0.5 text-caption text-muted">
                          {spec.subtitle}
                        </p>
                      </div>
                      <span
                        className={cn(
                          'mt-2 text-[11px] font-semibold',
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
                className="rounded-2xl bg-card p-4 lg:p-5 [@media(max-height:860px)]:p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5 [@media(max-height:860px)]:pb-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Chip tone={tierSpec.tone}>{tierSpec.badge}</Chip>
                    <h3 className="font-display text-body font-bold text-ink lg:text-h3">
                      {tierSpec.title}
                    </h3>
                    {detectedHardware?.tier === activeTier && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-mint/45 bg-mint-wash px-2.5 py-0.5 text-[10.5px] font-semibold text-mint-ink">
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

                <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 lg:gap-3 [@media(max-height:860px)]:mt-2.5 [@media(max-height:860px)]:gap-2">
                  <SpecTile
                    icon={<Cpu className="size-4 text-blue-ink" aria-hidden="true" />}
                    label="Hardware Target & Memory"
                    value={tierSpec.hardwareTarget}
                  />
                  <SpecTile
                    icon={<Sparkles className="size-4 text-blue-ink" aria-hidden="true" />}
                    label="Reasoning & Summarization"
                    value={tierSpec.llm}
                  />
                  <SpecTile
                    icon={<Eye className="size-4 text-blue-ink" aria-hidden="true" />}
                    label="Diagram & Figure Vision"
                    value={tierSpec.vision}
                  />
                  <SpecTile
                    icon={<Code2 className="size-4 text-blue-ink" aria-hidden="true" />}
                    label="Code Block Narration"
                    value={tierSpec.codeNarration}
                  />
                  <SpecTile
                    icon={<Volume2 className="size-4 text-blue-ink" aria-hidden="true" />}
                    label="Neural Speech Engine"
                    value={tierSpec.tts}
                  />
                  <SpecTile
                    icon={<FileText className="size-4 text-blue-ink" aria-hidden="true" />}
                    label="Scanned PDFs & OCR"
                    value={tierSpec.ocr}
                  />
                </div>
              </SpotlightCard>
            </div>
          )}

          {slideIndex === 2 && (
            <div className="space-y-3 lg:space-y-4 [@media(max-height:860px)]:space-y-2.5">
              <div className="text-center">
                <KineticHeadline
                  lines={['Ready when you are.']}
                  className="font-display text-[1.8rem] font-extrabold leading-[1.06] tracking-[-0.02em] text-ink sm:text-[2.2rem] lg:text-[2.6rem] xl:text-[2.9rem] [@media(max-height:860px)]:text-[1.95rem]"
                />
                <p className="mx-auto mt-1.5 max-w-[70ch] text-label text-muted lg:text-body [@media(max-height:860px)]:text-caption">
                  Sign in to your workspace or create a new local profile to get
                  started.
                </p>
              </div>

              <div className="grid gap-3.5 md:grid-cols-2 lg:gap-4">
                <SpotlightCard
                  tone="blue"
                  className="flex flex-col justify-between gap-3 rounded-2xl bg-card p-5 lg:p-6 [@media(max-height:860px)]:p-4"
                >
                  <div>
                    <span className="flex size-10 items-center justify-center rounded-xl bg-blue-wash text-blue-ink lg:size-11">
                      <Layers className="size-5" aria-hidden="true" />
                    </span>
                    <h3 className="mt-2.5 font-display text-h3 font-bold text-ink lg:text-h2">
                      Sign in to Workspace
                    </h3>
                    <p className="mt-1 text-caption text-muted lg:text-label">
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
                  className="flex flex-col justify-between gap-3 rounded-2xl bg-card p-5 lg:p-6 [@media(max-height:860px)]:p-4"
                >
                  <div>
                    <span className="flex size-10 items-center justify-center rounded-xl bg-mint-wash text-mint-ink lg:size-11">
                      <UserPlus className="size-5" aria-hidden="true" />
                    </span>
                    <h3 className="mt-2.5 font-display text-h3 font-bold text-ink lg:text-h2">
                      Create Local Profile
                    </h3>
                    <p className="mt-1 text-caption text-muted lg:text-label">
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
              <div className="rounded-2xl border-[1.5px] border-line bg-card/90 p-4 lg:p-5 [@media(max-height:860px)]:p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Chip tone="blue">
                      <Sparkles className="size-3.5" aria-hidden="true" />
                      And much more inside
                    </Chip>
                    <p className="text-caption font-semibold text-ink lg:text-label">
                      These first 2 slides are only a preview of your workspace.
                    </p>
                  </div>
                  <span className="text-caption font-medium text-muted">
                    100% local &amp; private on your device
                  </span>
                </div>

                <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 lg:gap-3 [@media(max-height:860px)]:mt-2 [@media(max-height:860px)]:gap-2">
                  {WORKSPACE_EXTRAS.map((extra) => {
                    const Icon = extra.icon;
                    return (
                      <div
                        key={extra.title}
                        className="rounded-xl border border-line bg-paper-alt px-3.5 py-2.5 lg:px-4 lg:py-3 [@media(max-height:860px)]:px-3 [@media(max-height:860px)]:py-2"
                      >
                        <p className="flex items-center gap-2 font-display text-caption font-bold text-ink lg:text-label">
                          <Icon
                            className="size-3.5 shrink-0 text-blue-ink"
                            aria-hidden="true"
                          />
                          {extra.title}
                        </p>
                        <p className="mt-0.5 text-[11.5px] leading-snug text-muted lg:text-caption">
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
      <div className="flex items-center justify-between gap-4 border-t-[1.5px] border-line/80 pt-2.5 lg:pt-3">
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
              'flex size-10 items-center justify-center rounded-full border-[1.5px] border-line bg-card text-ink shadow-xs transition-colors hover:border-blue/45 hover:text-blue-ink lg:size-11',
              slideIndex === 0 && 'invisible pointer-events-none',
            )}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
          </button>
        </MagneticWrap>

        <div
          role="tablist"
          aria-label="Slide progress"
          className="flex items-center gap-2.5"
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
                  'h-2.5 rounded-full transition-all duration-200',
                  active ? 'w-8 bg-blue' : 'w-2.5 bg-line hover:bg-muted/60',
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
              'flex size-10 items-center justify-center rounded-full bg-blue text-white shadow-xs transition-colors hover:bg-blue-ink lg:size-11',
              slideIndex === 2 && 'invisible pointer-events-none',
            )}
          >
            <ArrowRight className="size-4" aria-hidden="true" />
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
    <div className="flex min-h-[76px] flex-col justify-between rounded-xl border border-line bg-paper-alt px-3.5 py-2.5 lg:min-h-[86px] lg:px-4 lg:py-3 [@media(max-height:860px)]:min-h-[68px] [@media(max-height:860px)]:px-3 [@media(max-height:860px)]:py-2">
      <p className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wide text-muted lg:text-[11px]">
        {icon}
        {label}
      </p>
      <p className="mt-1 text-caption font-semibold text-ink lg:text-label">{value}</p>
    </div>
  );
}
