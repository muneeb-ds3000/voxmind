'use client';

import { FileCheck2, FileText, FolderOpen, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
  type ActiveDownloadPopup,
  extractFolderName,
  formatNotificationBytes,
  useNotificationsStore,
} from '@/lib/stores/notifications';
import { getDesktopBridge } from '@/lib/utils/apiBaseUrl';

const AUTO_DISMISS_MS = 7000;
const TICK_MS = 100;

function DownloadPopupCard({
  popup,
  onDismiss,
  onMarkRead,
}: {
  popup: ActiveDownloadPopup;
  onDismiss: () => void;
  onMarkRead: (id: string) => void;
}) {
  const reduceMotion = useReducedMotion();
  const [progressPct, setProgressPct] = useState(100);
  const pausedRef = useRef(false);

  useEffect(() => {
    let remainingMs = AUTO_DISMISS_MS;
    const timerId = window.setInterval(() => {
      if (pausedRef.current) return;
      remainingMs = Math.max(0, remainingMs - TICK_MS);
      setProgressPct((remainingMs / AUTO_DISMISS_MS) * 100);
      if (remainingMs <= 0) {
        window.clearInterval(timerId);
        onDismiss();
      }
    }, TICK_MS);

    return () => window.clearInterval(timerId);
  }, [popup.id, onDismiss]);

  const handleOpenFile = async () => {
    const bridge = getDesktopBridge();
    onMarkRead(popup.notificationId);
    onDismiss();
    if (!bridge?.openFile) return;
    const res = await bridge.openFile(popup.filePath);
    if (!res.ok) {
      toast.error(res.error || 'Could not open downloaded file.');
    }
  };

  const handleShowInFolder = async () => {
    const bridge = getDesktopBridge();
    onMarkRead(popup.notificationId);
    onDismiss();
    if (!bridge?.showInFolder) return;
    const res = await bridge.showInFolder(popup.filePath);
    if (!res.ok) {
      toast.error(res.error || 'Could not open download folder.');
    }
  };

  const sizeLabel = formatNotificationBytes(popup.sizeBytes);
  const folderName = extractFolderName(popup.filePath);
  const metaText = [sizeLabel, folderName].filter(Boolean).join(' · ') || 'Saved on your computer';

  return (
    <motion.div
      role="status"
      aria-live="polite"
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -12, scale: 0.97 }}
      animate={reduceMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.97 }}
      transition={{ duration: reduceMotion ? 0.12 : 0.2, ease: [0.22, 1, 0.36, 1] }}
      onMouseEnter={() => {
        pausedRef.current = true;
      }}
      onMouseLeave={() => {
        pausedRef.current = false;
      }}
      onFocusCapture={() => {
        pausedRef.current = true;
      }}
      onBlurCapture={() => {
        pausedRef.current = false;
      }}
      className="pointer-events-auto relative overflow-hidden rounded-xl border-[1.5px] border-line bg-card/95 text-ink shadow-xl backdrop-blur-md"
    >
      <div className="p-3.5">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-mint/40 bg-mint-wash text-mint-ink">
              <FileCheck2 className="size-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-mint-ink">
                Download complete
              </p>
              <p
                className="truncate text-body font-semibold text-ink"
                title={popup.filename}
              >
                {popup.filename}
              </p>
              <p className="truncate text-[11px] text-muted">{metaText}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss download notification"
            className="shrink-0 rounded-md p-1 text-muted transition-colors hover:bg-paper-alt hover:text-ink"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleOpenFile()}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue px-3 py-1.5 text-caption font-semibold text-white transition-colors hover:bg-blue/90"
          >
            <FileText className="size-3.5 shrink-0" aria-hidden="true" />
            <span>Open file</span>
          </button>
          <button
            type="button"
            onClick={() => void handleShowInFolder()}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-paper-alt px-3 py-1.5 text-caption font-semibold text-ink transition-colors hover:border-blue/45 hover:bg-paper"
          >
            <FolderOpen className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
            <span>Open location</span>
          </button>
        </div>
      </div>

      <div className="h-[2.5px] w-full bg-paper-alt/80" aria-hidden="true">
        <div
          className="h-full bg-blue/80 transition-[width] duration-100 ease-linear"
          style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }}
        />
      </div>
    </motion.div>
  );
}

/**
 * Global desktop download listener + auto-dismissing top-right action pop-up.
 * Captures every file saved through Electron (`will-download`) and offers instant
 * one-click Open File / Open Location controls while logging the file in the
 * top-right Notification Center.
 */
export function DownloadPopup() {
  const activeDownloadPopup = useNotificationsStore((s) => s.activeDownloadPopup);
  const dismissDownloadPopup = useNotificationsStore((s) => s.dismissDownloadPopup);
  const markRead = useNotificationsStore((s) => s.markRead);

  useEffect(() => {
    useNotificationsStore.getState().hydrate();
    const bridge = getDesktopBridge();
    if (!bridge?.onDownloadComplete) return;
    return bridge.onDownloadComplete((payload) => {
      useNotificationsStore.getState().recordDownload(payload);
    });
  }, []);

  return (
    <div
      className="pointer-events-none fixed right-4 top-[calc(68px+var(--desktop-tb-h,0px))] z-50 w-[348px] max-w-[calc(100vw-2rem)] sm:right-6"
      aria-label="Recent download actions"
    >
      <AnimatePresence mode="wait">
        {activeDownloadPopup && (
          <DownloadPopupCard
            key={activeDownloadPopup.id}
            popup={activeDownloadPopup}
            onDismiss={dismissDownloadPopup}
            onMarkRead={markRead}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
