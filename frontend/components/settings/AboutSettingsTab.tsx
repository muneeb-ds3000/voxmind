'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Download, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ProgressBar } from '@/components/ui/States';
import { Toggle } from '@/components/ui/Toggle';
import { useTier } from '@/lib/hooks/queries';
import type { CudaDownloadState, DesktopUpdateState, OllamaAccelState, VoxMindDesktopBridge } from '@/lib/utils/apiBaseUrl';
import { cn } from '@/lib/utils/cn';
import { formatEta, formatTransferSize, formatTransferSpeed } from '@/lib/utils/downloadProgress';
import { formatBytes } from '@/lib/utils/format';

/* -------------------------------------------------------------------- About */
export function AboutSettingsTab() {
  const { data: tierData } = useTier();
  const [desktopVersion, setDesktopVersion] = useState<string | null>(null);
  const [updateState, setUpdateState] = useState<DesktopUpdateState | null>(null);
  const [accelState, setAccelState] = useState<OllamaAccelState | null>(null);
  const [cudaDownload, setCudaDownload] = useState<CudaDownloadState | null>(null);
  const [togglingAccel, setTogglingAccel] = useState(false);
  const [cudaBusy, setCudaBusy] = useState(false);

  useEffect(() => {
    const bridge = (window as Window & { voxmindDesktop?: VoxMindDesktopBridge }).voxmindDesktop;
    if (!bridge?.isDesktop) return;

    let active = true;
    void bridge.getOllamaAccelState?.().then((state) => {
      if (!active || !state) return;
      setAccelState(state);
      if (state.cudaDownload) setCudaDownload(state.cudaDownload);
    });
    const unsubCuda = bridge.onCudaRunnerProgress?.((dlState) => {
      if (!active) return;
      setCudaDownload(dlState);
      if (
        dlState.status === 'installed' ||
        dlState.status === 'error' ||
        dlState.status === 'cancelled'
      ) {
        void bridge.getOllamaAccelState?.().then((state) => {
          if (active && state) setAccelState(state);
        });
      }
    });
    const updater = bridge.updater;
    if (!updater) {
      Promise.resolve(bridge.version ?? '1.0.0').then((ver) => {
        if (active) setDesktopVersion(ver);
      });
      return () => {
        active = false;
        unsubCuda?.();
      };
    }

    void updater.getState().then((next) => {
      if (!active) return;
      setDesktopVersion(bridge.version ?? next.currentVersion);
      setUpdateState(next);
    });
    const unsubscribe = updater.onStatus((next) => {
      if (active) setUpdateState(next);
    });
    return () => {
      active = false;
      unsubscribe();
      unsubCuda?.();
    };
  }, []);

  const bridge =
    typeof window !== 'undefined'
      ? (window as Window & { voxmindDesktop?: VoxMindDesktopBridge }).voxmindDesktop
      : undefined;
  const updater = bridge?.updater;

  const badgeLabel =
    updateState?.status === 'checking'
      ? 'Checking…'
      : updateState?.status === 'not-available'
        ? 'Up to date'
        : updateState?.status === 'available'
          ? `v${updateState.availableVersion} available`
          : updateState?.status === 'downloading'
            ? `Downloading ${updateState.percent}%`
            : updateState?.status === 'downloaded'
              ? 'Ready to install'
              : null;

  const isNeutralNotice =
    updateState?.error === 'No published updates found yet.';

  const signals = tierData?.signals;
  const isNvidiaGpu = signals?.gpu_vendor?.toLowerCase() === 'nvidia';
  const cudaDriverMajor = signals?.cuda_driver_major ?? null;
  const cudaDriverSupported = cudaDriverMajor === null || cudaDriverMajor >= 12;
  const recommendedCudaBackend: 'cuda_v13' | 'cuda_v12' =
    cudaDriverMajor !== null && cudaDriverMajor < 13 ? 'cuda_v12' : 'cuda_v13';
  const cudaDownloadLabel =
    recommendedCudaBackend === 'cuda_v13' ? 'CUDA 13 (~610 MB)' : 'CUDA 12 (~894 MB)';
  const activeDl = cudaDownload ?? accelState?.cudaDownload ?? null;
  const isCudaDownloading =
    activeDl?.status === 'downloading' || activeDl?.status === 'extracting';
  const activeBackendLabel =
    accelState?.activeBackend === 'cuda'
      ? 'NVIDIA CUDA'
      : accelState?.activeBackend === 'vulkan'
        ? 'Vulkan'
        : accelState?.activeBackend === 'cpu'
          ? 'CPU'
          : null;

  return (
    <div className="max-w-3xl space-y-6">
      <Card className="p-6">
        <h3 className="font-display text-h2 font-bold text-ink">
          VoxMind Desktop Workspace
        </h3>
        <p className="mt-2 text-body text-muted">
          VoxMind turns the documents and images on your computer into structured study
          notes and natural spoken audio. Extraction, OCR, reasoning, and speech
          synthesis all run locally on your machine — nothing you upload leaves your device.
        </p>
        <p className="mt-3 text-caption font-semibold text-mint-ink">
          ✦ 100% local-first · Multi-profile desktop architecture
        </p>
      </Card>

      {desktopVersion && (
        <Card className="p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-h3 font-bold text-ink">
                Desktop App &amp; Updates
              </h3>
              <p className="mt-0.5 text-caption text-muted">
                Installed version v{desktopVersion}
                {updateState?.checkedAt
                  ? ` · Last checked ${new Date(updateState.checkedAt).toLocaleString()}`
                  : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {accelState?.managed && activeBackendLabel && (
                <span className="rounded-full border border-blue/30 bg-blue-wash px-3 py-1 text-caption font-semibold text-blue-ink">
                  AI Runtime: {activeBackendLabel}
                </span>
              )}
              {badgeLabel && (
                <span className="rounded-full border border-line bg-paper-alt px-3 py-1 text-caption font-semibold text-ink">
                  {badgeLabel}
                </span>
              )}
            </div>
          </div>

          {updateState?.status === 'downloading' && (
            <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-paper-alt">
              <div
                className="h-full rounded-full bg-blue transition-all duration-300"
                style={{ width: `${Math.max(4, updateState.percent)}%` }}
              />
            </div>
          )}

          {updateState?.error && (
            <p
              className={cn(
                'mt-3 rounded-md border px-3 py-2 text-caption',
                isNeutralNotice
                  ? 'border-line bg-paper-alt/70 text-muted'
                  : 'border-coral/30 bg-coral-wash/60 text-coral-ink',
              )}
            >
              {updateState.error}
            </p>
          )}

          {updateState?.releaseNotes && (
            <p className="mt-3 rounded-md border border-line bg-paper-alt/70 px-3 py-2 text-caption text-muted">
              {updateState.releaseNotes}
            </p>
          )}

          {updater?.setAutoCheckEnabled && (
            <div className="mt-4 border-t border-line/70 pt-4">
              <Toggle
                label="Check for updates automatically"
                description="Check for new VoxMind releases on startup. You still decide when to download and install."
                checked={updateState?.autoCheckEnabled ?? true}
                onChange={(next) => {
                  void updater.setAutoCheckEnabled?.(next).then((s) => {
                    if (s) setUpdateState(s);
                  });
                }}
              />
            </div>
          )}

          {accelState?.managed &&
            (isNvidiaGpu || accelState.cudaInstalled) &&
            bridge?.downloadCudaRunner && (
              <div
                className={cn(
                  'mt-4 space-y-3 border-t border-line/70 pt-4',
                  cudaBusy && 'pointer-events-none opacity-60',
                )}
              >
                <div>
                  <p className="text-body font-medium text-ink">
                    NVIDIA CUDA Ollama Accelerator
                  </p>
                  <p className="mt-0.5 text-caption text-muted">
                    Downloads native NVIDIA CUDA libraries into your local app data for maximum LLM &amp; Vision throughput alongside the bundled Vulkan runtime.
                  </p>
                </div>

                {isCudaDownloading && activeDl ? (
                  <div className="space-y-2 rounded-lg border border-line bg-paper-alt/60 p-3.5">
                    <div className="flex items-center justify-between gap-2 text-caption font-medium text-ink">
                      <span className="truncate">
                        {activeDl.currentFile ?? 'Downloading NVIDIA CUDA runner…'}
                      </span>
                      <span className="shrink-0 font-mono tabular">
                        {Math.round(activeDl.percent)}%
                      </span>
                    </div>
                    <ProgressBar value={Math.round(activeDl.percent)} />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-muted">
                        {[
                          activeDl.totalBytes
                            ? `${formatTransferSize(activeDl.downloadedBytes)} / ${formatTransferSize(activeDl.totalBytes)}`
                            : null,
                          activeDl.bytesPerSecond > 0
                            ? formatTransferSpeed(activeDl.bytesPerSecond)
                            : null,
                          formatEta(activeDl.etaSeconds),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      {bridge.cancelCudaRunnerDownload && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => void bridge.cancelCudaRunnerDownload?.()}
                        >
                          Cancel
                        </Button>
                      )}
                    </div>
                  </div>
                ) : accelState.cudaInstalled && accelState.cudaVersionMatches !== false ? (
                  <div className="space-y-2.5">
                    <Toggle
                      label="Use NVIDIA CUDA runner"
                      description={
                        cudaBusy
                          ? 'Restarting local AI runtime…'
                          : 'Routes local Ollama LLM & Vision calls through your NVIDIA CUDA accelerator with automatic Vulkan fallback.'
                      }
                      checked={Boolean(accelState.cudaEnabled)}
                      onChange={(next) => {
                        if (cudaBusy) return;
                        setCudaBusy(true);
                        void bridge
                          .setCudaRunnerEnabled?.(next)
                          .then((updated) => {
                            if (updated) setAccelState(updated);
                            toast.success(
                              updated?.cudaEnabled
                                ? 'NVIDIA CUDA runner enabled.'
                                : 'Switched local AI runtime back to Vulkan.',
                            );
                          })
                          .catch(() => {
                            toast.error('Could not update NVIDIA CUDA runner setting.');
                          })
                          .finally(() => setCudaBusy(false));
                      }}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                      <span>
                        {[
                          accelState.cudaBackend === 'cuda_v12' ? 'CUDA 12' : 'CUDA 13',
                          accelState.cudaVersion ? `Ollama v${accelState.cudaVersion}` : null,
                          accelState.cudaSizeBytes ? formatBytes(accelState.cudaSizeBytes) : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      {bridge.removeCudaRunner && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
                          onClick={() => {
                            if (cudaBusy) return;
                            setCudaBusy(true);
                            void bridge
                              .removeCudaRunner?.()
                              .then((updated) => {
                                if (updated) {
                                  setAccelState(updated);
                                  if (updated.cudaDownload) setCudaDownload(updated.cudaDownload);
                                }
                                toast.success('Removed NVIDIA CUDA runner.');
                              })
                              .catch(() => {
                                toast.error('Could not remove NVIDIA CUDA runner.');
                              })
                              .finally(() => setCudaBusy(false));
                          }}
                        >
                          Remove CUDA runner
                        </Button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {accelState.cudaInstalled && accelState.cudaVersionMatches === false && (
                      <p className="rounded-md border border-sunny/45 bg-sunny-wash px-3 py-2 text-caption text-amber-ink">
                        Installed CUDA runner (v{accelState.cudaVersion}) does not match bundled Ollama (v{accelState.bundledOllamaVersion}). Update or remove it to re-enable CUDA.
                      </p>
                    )}
                    {!cudaDriverSupported ? (
                      <p className="rounded-md border border-line bg-paper-alt/70 px-3 py-2 text-caption text-muted">
                        NVIDIA GPU detected, but driver CUDA {cudaDriverMajor}.x is older than CUDA 12. Update your NVIDIA driver to enable the optional CUDA runner.
                      </p>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
                          onClick={() => {
                            if (cudaBusy) return;
                            setCudaBusy(true);
                            void bridge
                              .downloadCudaRunner?.({ backend: recommendedCudaBackend })
                              .then((res) => {
                                if (res?.state) setCudaDownload(res.state);
                                if (res?.accel) setAccelState(res.accel);
                                toast.success('NVIDIA CUDA Ollama accelerator installed.');
                              })
                              .catch(() => {
                                toast.error('NVIDIA CUDA download failed.');
                              })
                              .finally(() => setCudaBusy(false));
                          }}
                        >
                          {accelState.cudaInstalled && accelState.cudaVersionMatches === false
                            ? `Update CUDA runner (${cudaDownloadLabel})`
                            : `Download NVIDIA CUDA accelerator (${cudaDownloadLabel})`}
                        </Button>
                        {accelState.cudaInstalled && bridge.removeCudaRunner && (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
                            onClick={() => {
                              if (cudaBusy) return;
                              setCudaBusy(true);
                              void bridge
                                .removeCudaRunner?.()
                                .then((updated) => {
                                  if (updated) setAccelState(updated);
                                  toast.success('Removed outdated CUDA runner.');
                                })
                                .finally(() => setCudaBusy(false));
                            }}
                          >
                            Remove
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {activeDl?.status === 'error' && activeDl.error && (
                  <p className="rounded-md border border-coral/30 bg-coral-wash/60 px-3 py-2 text-caption text-coral-ink">
                    {activeDl.error}
                  </p>
                )}

                {accelState.cudaFallbackActive && (
                  <p className="rounded-md border border-sunny/45 bg-sunny-wash px-3 py-2 text-caption text-amber-ink">
                    Switched back to Vulkan automatically after an NVIDIA CUDA error
                    {accelState.cudaFallbackReason ? ` (${accelState.cudaFallbackReason})` : ''}.
                  </p>
                )}
              </div>
            )}

          {accelState?.managed &&
            !isNvidiaGpu &&
            !(signals?.usable_gpu && signals?.gpu_vendor?.toLowerCase() !== 'intel') &&
            accelState.vulkanEnabled &&
            accelState.activeBackend !== 'cuda' &&
            bridge?.setIgpuAcceleration && (
            <div
              className={cn(
                'mt-4 border-t border-line/70 pt-4',
                togglingAccel && 'pointer-events-none opacity-60',
              )}
            >
              <Toggle
                label="Hardware acceleration (integrated GPU)"
                description={
                  togglingAccel
                    ? 'Restarting local AI runtime…'
                    : 'Uses Intel Iris Xe / AMD integrated GPU via Vulkan for faster local AI inference with automatic CPU fallback.'
                }
                checked={accelState.igpuAcceleration}
                onChange={(next) => {
                  if (togglingAccel) return;
                  setTogglingAccel(true);
                  void bridge
                    .setIgpuAcceleration?.(next)
                    .then((updated) => {
                      if (updated) setAccelState(updated);
                      toast.success(
                        updated?.igpuAcceleration
                          ? 'Integrated GPU acceleration enabled.'
                          : 'Switched local AI runtime to CPU mode.',
                      );
                    })
                    .catch(() => {
                      toast.error('Could not update integrated GPU acceleration setting.');
                    })
                    .finally(() => setTogglingAccel(false));
                }}
              />
              {accelState.igpuFallbackActive && (
                <p className="mt-2 rounded-md border border-sunny/45 bg-sunny-wash px-3 py-2 text-caption text-amber-ink">
                  Switched back to CPU mode automatically after an integrated GPU error
                  {accelState.igpuFallbackReason ? ` (${accelState.igpuFallbackReason})` : ''}. You can re-enable it above after updating graphics drivers.
                </p>
              )}
            </div>
          )}

          <div className="mt-4 flex flex-wrap gap-2.5">
            {updater && updateState?.status === 'available' && (
              <Button size="sm" onClick={() => void updater.downloadUpdate()}>
                Download v{updateState.availableVersion}
              </Button>
            )}
            {updater && updateState?.status === 'downloaded' && (
              <Button size="sm" onClick={() => void updater.installUpdate()}>
                Restart &amp; install
              </Button>
            )}
            {updater &&
              updateState?.status !== 'available' &&
              updateState?.status !== 'downloaded' && (
                <Button
                  size="sm"
                  loading={updateState?.status === 'checking' || updateState?.status === 'downloading'}
                  disabled={!updateState?.supported}
                  onClick={() => void updater.checkForUpdates()}
                >
                  Check for updates
                </Button>
              )}
            {bridge?.openDataFolder && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void bridge.openDataFolder?.()}
              >
                Open Data Folder
              </Button>
            )}
            {bridge?.openLogsFolder && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void bridge.openLogsFolder?.()}
              >
                Open Logs
              </Button>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
