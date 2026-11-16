/**
 * Pure client-side Web Audio recorder producing 16 kHz mono 16-bit PCM WAV
 * blobs for VoxMind's 100% offline `/api/system/transcribe` endpoint.
 * Never uses browser cloud speech APIs (e.g. webkitSpeechRecognition).
 */

export interface WavRecorderSession {
  stop: () => Promise<Blob>;
  cancel: () => void;
}

function downsampleBuffer(
  samples: Float32Array,
  inputRate: number,
  targetRate = 16000,
): Float32Array {
  if (samples.length === 0) return samples;

  // Boxcar anti-alias averaging when downsampling (e.g. 48 kHz -> 16 kHz)
  let output: Float32Array;
  if (inputRate === targetRate || inputRate < targetRate) {
    output = new Float32Array(samples);
  } else {
    const ratio = inputRate / targetRate;
    const outputLength = Math.max(1, Math.round(samples.length / ratio));
    output = new Float32Array(outputLength);
    for (let i = 0; i < outputLength; i += 1) {
      const start = Math.floor(i * ratio);
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let acc = 0;
      for (let j = start; j < end; j += 1) {
        acc += samples[j] ?? 0;
      }
      output[i] = acc / (end - start);
    }
  }

  // Remove DC offset and gently normalize quiet mic input without boosting near-silence
  let mean = 0;
  for (let i = 0; i < output.length; i += 1) {
    mean += output[i];
  }
  mean /= output.length;

  let maxAbs = 0;
  for (let i = 0; i < output.length; i += 1) {
    const centered = output[i] - mean;
    output[i] = centered;
    const abs = Math.abs(centered);
    if (abs > maxAbs) maxAbs = abs;
  }

  if (maxAbs > 0.004 && maxAbs < 0.7) {
    const gain = Math.min(6, 0.85 / maxAbs);
    for (let i = 0; i < output.length; i += 1) {
      output[i] = Math.max(-1, Math.min(1, output[i] * gain));
    }
  }

  return output;
}

function encodeWavPcm16(samples: Float32Array, sampleRate: number): Blob {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk length
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export async function startWavRecording(): Promise<WavRecorderSession> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone recording is unavailable in this browser.');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
    },
  });

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const silentGain = ctx.createGain();
  silentGain.gain.value = 0;

  const chunks: Float32Array[] = [];
  let totalLength = 0;

  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    const copy = new Float32Array(input.length);
    copy.set(input);
    chunks.push(copy);
    totalLength += copy.length;
  };

  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(ctx.destination);

  const cleanup = async () => {
    try {
      processor.disconnect();
      source.disconnect();
      silentGain.disconnect();
    } catch {
      /* ignore teardown errors */
    }
    stream.getTracks().forEach((track) => track.stop());
    if (ctx.state !== 'closed') {
      await ctx.close().catch(() => {});
    }
  };

  return {
    stop: async () => {
      const sampleRate = ctx.sampleRate;
      await cleanup();

      const merged = new Float32Array(totalLength);
      let cursor = 0;
      for (const chunk of chunks) {
        merged.set(chunk, cursor);
        cursor += chunk.length;
      }

      const targetRate = sampleRate >= 16000 ? 16000 : sampleRate;
      const resampled = downsampleBuffer(merged, sampleRate, targetRate);
      return encodeWavPcm16(resampled, targetRate);
    },
    cancel: () => {
      void cleanup();
    },
  };
}
