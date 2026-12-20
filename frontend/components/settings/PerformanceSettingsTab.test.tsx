import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Window } from 'happy-dom';
import { createElement, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockTier = vi.fn();
const mockLlmStatus = vi.fn();
const mockFastMode = vi.fn();
const mockCpuVision = vi.fn();
const mockTtsAccel = vi.fn();
const mockPiper = vi.fn();
const mockEmbeddings = vi.fn();
const mockStt = vi.fn();

vi.mock('@/lib/utils/cn', () => ({
  cn: (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' '),
}));

vi.mock('@/lib/utils/downloadProgress', () => ({
  formatEta: () => null,
  formatTransferSize: (b: number) => `${b} B`,
  formatTransferSpeed: (bps: number) => `${bps} B/s`,
}));

vi.mock('@/lib/utils/format', () => ({
  formatBytes: (b: number) => `${b} B`,
}));

vi.mock('@/lib/api/client', () => ({
  ApiError: class ApiError extends Error {
    status = 500;
  },
}));

vi.mock('@/components/ui/Button', () => ({
  Button: ({ children, onClick, disabled }: { children?: ReactNode; onClick?: () => void; disabled?: boolean }) =>
    createElement('button', { type: 'button', onClick, disabled }, children),
}));

vi.mock('@/components/ui/Card', () => ({
  Card: ({ children, className }: { children?: ReactNode; className?: string }) =>
    createElement('div', { className }, children),
}));

vi.mock('@/components/ui/Segmented', () => ({
  Segmented: ({ options, onChange }: { options: Array<{ value: string; label: string }>; onChange: (v: string) => void }) =>
    createElement(
      'div',
      null,
      options.map((opt) =>
        createElement('button', { key: opt.value, type: 'button', onClick: () => onChange(opt.value) }, opt.label),
      ),
    ),
}));

vi.mock('@/components/ui/States', () => ({
  ProgressBar: ({ value }: { value: number }) =>
    createElement('div', { role: 'progressbar', 'aria-valuenow': value }),
}));

vi.mock('@/components/ui/Toggle', () => ({
  Toggle: ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) =>
    createElement(
      'label',
      null,
      createElement('input', { type: 'checkbox', checked, onChange: () => onChange(!checked) }),
      label,
    ),
}));

vi.mock('@/lib/hooks/queries', () => ({
  queryKeys: { setupProgress: ['setup', 'progress'] },
  useTier: () => ({ data: mockTier() }),
  useDownloadProgress: () => ({ data: null }),
}));

vi.mock('@/lib/api/endpoints', () => ({
  systemApi: {
    llmEngineStatus: () => mockLlmStatus(),
    fastModeStatus: () => mockFastMode(),
    cpuVisionStatus: () => mockCpuVision(),
    ttsAccelStatus: () => mockTtsAccel(),
    piperStatus: () => mockPiper(),
    embeddingsStatus: () => mockEmbeddings(),
    sttStatus: () => mockStt(),
  },
  userApi: {},
}));

vi.mock('@/lib/stores/auth', () => ({
  useAuthStore: (selector: (s: { user: Record<string, unknown>; setUser: () => void }) => unknown) =>
    selector({
      user: {
        id: 1,
        name: 'Muneeb',
        email: 'muneeb@example.com',
        ai_fast_mode: false,
        ai_fast_mode_tier: null,
        tts_engine_mode: 'kokoro',
      },
      setUser: vi.fn(),
    }),
}));

import {
  computeRecommendedBoosters,
  PerformanceSettingsTab,
  SettingInfoPopover,
} from './PerformanceSettingsTab';

describe('computeRecommendedBoosters', () => {
  it('recommends NVIDIA GPU AI + GPU Voice on an unboosted RTX Tier A PC', () => {
    const rec = computeRecommendedBoosters({
      tier: 'A',
      isNvidiaGpu: true,
      cudaDriverSupported: true,
      usableGpu: true,
      cudaAiReady: false,
      cudaAiManaged: true,
      hwVoiceKind: 'cuda',
      hwVoiceReady: false,
      piperInstalled: false,
      embeddingsInstalled: false,
      cpuVisionRecommended: false,
      cpuVisionInstalled: false,
    });
    expect(Array.from(rec)).toEqual(['nvidia_ai', 'gpu_voice']);
  });

  it('recommends Express Voice + Fast Image Reader on a CPU-only Tier B laptop', () => {
    const rec = computeRecommendedBoosters({
      tier: 'B',
      isNvidiaGpu: false,
      cudaDriverSupported: false,
      usableGpu: false,
      cudaAiReady: false,
      cudaAiManaged: false,
      hwVoiceKind: 'openvino',
      hwVoiceReady: false,
      piperInstalled: false,
      embeddingsInstalled: false,
      cpuVisionRecommended: true,
      cpuVisionInstalled: false,
    });
    expect(Array.from(rec)).toEqual(['express_voice', 'cpu_vision']);
  });

  it('recommends Express Voice + Meaning-Based Search on Tier D', () => {
    const rec = computeRecommendedBoosters({
      tier: 'D',
      isNvidiaGpu: false,
      cudaDriverSupported: false,
      usableGpu: false,
      cudaAiReady: false,
      cudaAiManaged: false,
      hwVoiceKind: null,
      hwVoiceReady: false,
      piperInstalled: false,
      embeddingsInstalled: false,
      cpuVisionRecommended: false,
      cpuVisionInstalled: false,
    });
    expect(Array.from(rec)).toEqual(['express_voice', 'semantic_search']);
  });

  it('returns empty set once top boosters are already installed', () => {
    const rec = computeRecommendedBoosters({
      tier: 'A',
      isNvidiaGpu: true,
      cudaDriverSupported: true,
      usableGpu: true,
      cudaAiReady: true,
      cudaAiManaged: true,
      hwVoiceKind: 'cuda',
      hwVoiceReady: true,
      piperInstalled: true,
      embeddingsInstalled: true,
      cpuVisionRecommended: false,
      cpuVisionInstalled: false,
    });
    expect(rec.size).toBe(0);
  });
});

describe('SettingInfoPopover & PerformanceSettingsTab', () => {
  let domWin: Window;
  const savedGlobals: Record<string, unknown> = {};

  beforeEach(() => {
    domWin = new Window({ url: 'http://127.0.0.1:3000/app/settings?tab=performance' });
    for (const key of [
      'window',
      'document',
      'HTMLElement',
      'Element',
      'Node',
      'Event',
      'MouseEvent',
      'KeyboardEvent',
      'PointerEvent',
      'getComputedStyle',
    ] as const) {
      savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
      (globalThis as Record<string, unknown>)[key] = (domWin as unknown as Record<string, unknown>)[key];
    }
  });

  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
    await domWin.close();
    for (const [key, val] of Object.entries(savedGlobals)) {
      if (val === undefined) {
        delete (globalThis as Record<string, unknown>)[key];
      } else {
        (globalThis as Record<string, unknown>)[key] = val;
      }
    }
    vi.clearAllMocks();
  });

  it('opens and closes SettingInfoPopover via click and Escape', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    flushSync(() => {
      root.render(
        createElement(SettingInfoPopover, {
          info: {
            title: 'GPU Voice Acceleration',
            whatItDoes: 'Runs Studio voices directly on your GPU.',
            speedImpact: '15x real-time narration.',
            sizeAndTradeoff: '~770 MB one-time download.',
            technical: 'onnxruntime-gpu CUDA 13',
          },
        }),
      );
    });

    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Details about GPU Voice Acceleration"]',
    );
    expect(trigger).not.toBeNull();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    flushSync(() => {
      trigger!.click();
    });

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain('15x real-time narration.');
    expect(dialog!.textContent).toContain('Tech: onnxruntime-gpu CUDA 13');

    flushSync(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    flushSync(() => root.unmount());
  });

  it('hides CPU laptop options on full-GPU Tier A and hides AI card on Tier D', async () => {
    mockLlmStatus.mockResolvedValue({
      engine: 'ollama',
      quant_profile: 'standard',
      speculative_draft_model: null,
      llama_server_available: true,
      llama_server_binary: 'llama-server.exe',
      llama_server_running: false,
      llama_server_backend: 'cuda_v13',
      kv_prefix_reuse: true,
    });
    mockFastMode.mockResolvedValue({
      eligible: true,
      enabled: false,
      model: 'qwen3.5:2b-q4_K_M',
      approx_size_mb: 1950,
      available: false,
      downloading: false,
      options: [
        {
          tier: 'B',
          label: 'Qwen 3.5 4B',
          description: 'Balanced',
          model: 'qwen3.5:4b-q4_K_M',
          approx_size_mb: 3300,
          available: false,
          downloading: false,
        },
      ],
    });
    mockCpuVision.mockResolvedValue({
      model: 'moondream:latest',
      installed: false,
      recommended: false,
      downloading: false,
      approx_size_mb: 1700,
    });
    mockTtsAccel.mockResolvedValue({
      package_installed: true,
      directml_available: false,
      providers: ['CPUExecutionProvider'],
      fp32_installed: true,
      fp16_installed: false,
      int8_installed: false,
      voices_installed: true,
      enabled: true,
      precision: 'fp32',
      use_gpu: true,
      active_backend: 'kokoro-onnx-cuda',
      downloading: false,
      dml_fallback_active: false,
      dml_fallback_reason: null,
      fp32_size_mb: 338,
      fp16_size_mb: 196,
      int8_size_mb: 115,
      cpu_workers: 3,
      hw_runtime_kind: 'cuda',
      hw_runtime_label: 'NVIDIA CUDA 13 GPU Speech Runtime',
      hw_runtime_size_mb: 770,
      hw_runtime_installed: true,
      hw_runtime_downloading: false,
      hw_fallback_active: false,
      hw_fallback_reason: null,
    });
    mockPiper.mockResolvedValue({
      runtime_available: true,
      installed: false,
      downloading: false,
      approx_size_mb: 63,
    });
    mockEmbeddings.mockResolvedValue({
      runtime_available: true,
      installed: false,
      downloading: false,
      approx_size_mb: 23,
    });
    mockStt.mockResolvedValue({
      active_engine: 'faster_whisper',
      moonshine_installed: false,
      moonshine_downloading: false,
      moonshine_size_mb: 31,
    });

    // 1. Tier A full-GPU RTX PC
    mockTier.mockReturnValue({
      tier: 'A',
      signals: {
        ram_gb: 15.9,
        usable_gpu: true,
        gpu_vendor: 'nvidia',
        gpu_name: 'NVIDIA GeForce RTX 5060 Ti',
        cuda_driver_major: 13,
      },
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    flushSync(() => {
      root.render(
        createElement(QueryClientProvider, { client: qc1 }, createElement(PerformanceSettingsTab)),
      );
    });
    await new Promise((r) => setTimeout(r, 40));

    expect(host.textContent).toContain('AI & Thinking Speed');
    expect(host.textContent).toContain('Instant Follow-Up Memory');
    expect(host.textContent).toContain('GPU Voice Acceleration');
    expect(host.textContent).toContain('Meaning-Based Search');
    expect(host.textContent).not.toContain('Lighter Laptop Memory Mode');
    expect(host.textContent).not.toContain('Integrated Graphics Boost');

    // 2. Tier D low-RAM PC hides the AI & Thinking Speed LLM card completely
    mockTier.mockReturnValue({
      tier: 'D',
      signals: {
        ram_gb: 4.0,
        usable_gpu: false,
        gpu_vendor: null,
        gpu_name: null,
        cuda_driver_major: null,
      },
    });
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    flushSync(() => {
      root.render(
        createElement(QueryClientProvider, { client: qc2 }, createElement(PerformanceSettingsTab)),
      );
    });
    await new Promise((r) => setTimeout(r, 40));

    expect(host.textContent).not.toContain('AI & Thinking Speed');
    expect(host.textContent).toContain('Voice & Audiobook Speed');
    expect(host.textContent).toContain('Smart Search & Voice Input');

    flushSync(() => root.unmount());
  });
});
