'use client';

import {
  Activity,
  Cpu,
  HardDrive,
  Mic,
  RefreshCw,
  ShieldCheck,
  Volume2,
} from 'lucide-react';

import { Card } from '@/components/ui/Card';
import { useSystemTelemetry } from '@/lib/hooks/queries';
import { cn } from '@/lib/utils/cn';

function formatBytesMb(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / (1024 * 1024))} MB`;
}

export function LiveTelemetryPanel() {
  const { data, isLoading, isFetching, refetch } = useSystemTelemetry(15_000);

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex size-9 items-center justify-center rounded-xl bg-mint-wash text-ink">
            <ShieldCheck className="size-4.5 text-mint" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-ink">
                Live Offline Telemetry &amp; Resource Monitor
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full border border-mint/30 bg-mint-wash px-2 py-0.5 text-[11px] font-semibold text-ink">
                100% Local · {data?.cloud_calls_made ?? 0} Cloud Calls
              </span>
            </div>
            <p className="text-xs text-muted">
              Real-time CPU, RAM, GPU VRAM, local Ollama loaded models, Kokoro TTS device, and offline STT engine.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void refetch()}
          disabled={isFetching}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-paper-alt px-3 py-1.5 text-xs font-medium text-ink hover:bg-card transition-colors disabled:opacity-50"
        >
          <RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />
          <span>Refresh</span>
        </button>
      </div>

      {isLoading && !data ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl border border-line bg-paper-alt" />
          ))}
        </div>
      ) : data ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {/* CPU & RAM */}
          <div className="rounded-xl border border-line bg-paper-alt/60 p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted">
              <span className="flex items-center gap-1.5 font-medium">
                <Cpu className="size-3.5 text-blue" />
                System Memory &amp; CPU
              </span>
              <span className="font-mono font-semibold text-ink">{data.cpu_percent}%</span>
            </div>
            <div className="text-sm font-semibold text-ink">
              {data.ram.used_gb} / {data.ram.total_gb} GB RAM
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
              <div
                className="h-full rounded-full bg-blue transition-all"
                style={{ width: `${Math.min(100, data.ram.percent)}%` }}
              />
            </div>
            <p className="text-[11px] text-muted">
              Tier {data.tier} · {data.cpu_cores ?? '—'} logical cores
            </p>
          </div>

          {/* GPU VRAM */}
          <div className="rounded-xl border border-line bg-paper-alt/60 p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted">
              <span className="flex items-center gap-1.5 font-medium">
                <HardDrive className="size-3.5 text-blue" />
                GPU Accelerator
              </span>
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 text-[10px] font-semibold',
                  data.gpu.usable ? 'bg-mint-wash text-ink' : 'bg-card text-muted border border-line',
                )}
              >
                {data.gpu.usable ? 'CUDA Active' : 'CPU Mode'}
              </span>
            </div>
            <div className="truncate text-sm font-semibold text-ink" title={data.gpu.name ?? 'CPU Only'}>
              {data.gpu.name ?? 'Integrated / CPU Path'}
            </div>
            {data.gpu.vram_total_mb ? (
              <>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
                  <div
                    className="h-full rounded-full bg-mint transition-all"
                    style={{
                      width: `${Math.min(
                        100,
                        ((data.gpu.vram_used_mb ?? 0) / data.gpu.vram_total_mb) * 100,
                      )}%`,
                    }}
                  />
                </div>
                <p className="text-[11px] text-muted">
                  VRAM: {data.gpu.vram_used_mb} / {data.gpu.vram_total_mb} MB ({data.gpu.vram_free_mb} MB free)
                </p>
              </>
            ) : (
              <p className="text-[11px] text-muted">
                All models routed cleanly through CPU inference
              </p>
            )}
          </div>

          {/* Ollama Engine */}
          <div className="rounded-xl border border-line bg-paper-alt/60 p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted">
              <span className="flex items-center gap-1.5 font-medium">
                <Activity className="size-3.5 text-blue" />
                Local Ollama LLM
              </span>
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 text-[10px] font-semibold',
                  data.ollama.reachable ? 'bg-mint-wash text-ink' : 'bg-coral-wash text-coral',
                )}
              >
                {data.ollama.reachable ? 'Online' : 'Offline'}
              </span>
            </div>
            <div className="truncate text-sm font-semibold text-ink">
              {data.tier === 'C' ? 'Disabled on Tier C' : data.ollama.active_model}
            </div>
            <p className="text-[11px] text-muted truncate">
              {data.ollama.running_models.length > 0
                ? `Loaded: ${data.ollama.running_models
                    .map((m) => `${m.name} (${formatBytesMb(m.size_vram_bytes || m.size_bytes)})`)
                    .join(', ')}`
                : `${data.ollama.installed_models.length} installed · dynamic num_ctx ${
                    data.ollama.dynamic_num_ctx ? 'ON' : 'OFF'
                  }`}
            </p>
          </div>

          {/* Audio & Speech */}
          <div className="rounded-xl border border-line bg-paper-alt/60 p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted">
              <span className="flex items-center gap-1.5 font-medium">
                <Volume2 className="size-3.5 text-blue" />
                Local TTS &amp; STT
              </span>
              <span className="rounded-full border border-line bg-card px-1.5 py-0.5 text-[10px] font-mono text-ink">
                {data.tts.configured_kokoro_device}
              </span>
            </div>
            <div className="text-sm font-semibold text-ink">
              Kokoro {data.tts.cached_pipelines.length > 0 ? `(${data.tts.cached_pipelines.join(', ')})` : 'Ready'}
            </div>
            <p className="flex items-center gap-1 text-[11px] text-muted truncate" title={data.stt_engine}>
              <Mic className="size-3 shrink-0" />
              <span className="truncate">{data.stt_engine}</span>
            </p>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
