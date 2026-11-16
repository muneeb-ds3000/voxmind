'use client';

import { Loader2, Mic, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { ApiError } from '@/lib/api/client';
import { systemApi } from '@/lib/api/endpoints';
import { cn } from '@/lib/utils/cn';
import { startWavRecording, type WavRecorderSession } from '@/lib/utils/wavRecorder';

interface OfflineMicButtonProps {
  disabled?: boolean;
  onStartRecording?: () => void;
  onTranscript: (text: string) => void;
}

export function OfflineMicButton({
  disabled = false,
  onStartRecording,
  onTranscript,
}: OfflineMicButtonProps) {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const sessionRef = useRef<WavRecorderSession | null>(null);

  useEffect(() => {
    return () => {
      sessionRef.current?.cancel();
      sessionRef.current = null;
    };
  }, []);

  const handleToggle = async () => {
    if (transcribing || disabled) return;

    if (!recording) {
      try {
        const session = await startWavRecording();
        sessionRef.current = session;
        setRecording(true);
        onStartRecording?.();
        toast.info('Recording offline voice query… click Stop when done.');
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Microphone permission denied or unavailable.';
        toast.error(msg);
      }
      return;
    }

    const active = sessionRef.current;
    sessionRef.current = null;
    setRecording(false);
    if (!active) return;

    setTranscribing(true);
    try {
      const wavBlob = await active.stop();
      const res = await systemApi.transcribe(wavBlob);
      const cleaned = res.text.trim();
      if (!cleaned) {
        toast.info('No speech detected. Try speaking slightly louder near the mic.');
      } else {
        onTranscript(cleaned);
        toast.success(`Transcribed locally (${res.engine})`);
      }
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Offline voice transcription failed. You can still type your question.';
      toast.error(msg);
    } finally {
      setTranscribing(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleToggle()}
      disabled={disabled || transcribing}
      title={
        recording
          ? 'Stop recording & transcribe locally'
          : 'Ask with offline voice mic (zero cloud)'
      }
      aria-label={recording ? 'Stop voice recording' : 'Start offline voice recording'}
      className={cn(
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition-all disabled:opacity-50',
        recording
          ? 'border-coral bg-coral text-white animate-pulse'
          : 'border-line bg-card text-muted hover:border-blue hover:text-blue-ink',
      )}
    >
      {transcribing ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : recording ? (
        <Square className="h-3.5 w-3.5 fill-current" />
      ) : (
        <Mic className="h-3.5 w-3.5" />
      )}
    </button>
  );
}
