import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/utils/cn', () => import('../../lib/utils/cn'));
vi.mock('@/lib/utils/format', () => import('../../lib/utils/format'));
vi.mock('@/lib/utils/apiBaseUrl', () => import('../../lib/utils/apiBaseUrl'));
vi.mock('@/lib/utils/parseExtractedText', () => import('../../lib/utils/parseExtractedText'));
vi.mock('@/lib/utils/pipelineLabels', () => import('../../lib/utils/pipelineLabels'));
vi.mock('@/lib/api/client', () => import('../../lib/api/client'));
vi.mock('@/lib/api/mediaToken', () => import('../../lib/api/mediaToken'));
vi.mock('@/lib/api/endpoints', () => import('../../lib/api/endpoints'));

import { audioApi } from '../../lib/api/endpoints';
import { useAudioStore } from '../../lib/stores/audio';
import type { AudioLiveStatus, FileDetail } from '../../types/api';

import { PipelineStepper } from './PipelineStepper';

function resetAudioStore() {
  useAudioStore.setState({
    track: null,
    isPlaying: false,
    isLoading: false,
    error: null,
    currentTime: 0,
    duration: 0,
    seekTarget: null,
    queue: [],
    activeSentence: null,
    jumpRequest: null,
  });
}

function makeLiveStatus(overrides: Partial<AudioLiveStatus> = {}): AudioLiveStatus {
  return {
    active: true,
    job_id: 'job-1',
    mode: 'full_text',
    total_segments: 4,
    completed_segments: 1,
    ready_duration_seconds: 5,
    chunks: [{ index: 0, duration_seconds: 5, start_offset: 0 }],
    timings: [{ text: 'First sentence.', start: 0, end: 5 }],
    done: false,
    final_available: false,
    ...overrides,
  };
}

describe('useAudioStore progressive live chunk playback', () => {
  beforeEach(() => {
    resetAudioStore();
    vi.restoreAllMocks();
  });

  it('starts live playback at chunk 0, buffers when next chunk is pending, and auto-advances on sync', async () => {
    vi.spyOn(audioApi, 'liveChunkUrl').mockImplementation(
      async (fileId, chunkIndex, mode) =>
        `http://localhost:8000/api/files/${fileId}/audio/live/${chunkIndex}?mode=${mode}&mt=tok`,
    );

    const ok = await useAudioStore.getState().startLive({
      fileId: 42,
      filename: 'chapter.pdf',
      mode: 'full_text',
      status: makeLiveStatus(),
      autoPlay: true,
    });
    expect(ok).toBe(true);
    let state = useAudioStore.getState();
    expect(state.track?.live?.activeChunkIndex).toBe(0);
    expect(state.isPlaying).toBe(true);
    expect(state.duration).toBe(5);

    // Chunk 1 not ready yet -> enters waitingForChunk state.
    const waitResult = await useAudioStore.getState().advanceLiveChunk();
    expect(waitResult).toBe('waiting');
    expect(useAudioStore.getState().track?.live?.waitingForChunk).toBe(true);
    expect(useAudioStore.getState().isPlaying).toBe(false);

    // Polling reports chunk 1 arrived -> syncLiveStatus wakes playback automatically.
    useAudioStore.getState().syncLiveStatus(
      42,
      'full_text',
      makeLiveStatus({
        completed_segments: 4,
        ready_duration_seconds: 15,
        chunks: [
          { index: 0, duration_seconds: 5, start_offset: 0 },
          { index: 1, duration_seconds: 10, start_offset: 5 },
        ],
      }),
    );

    await vi.waitFor(() => {
      state = useAudioStore.getState();
      expect(state.track?.live?.activeChunkIndex).toBe(1);
    });
    expect(state.track?.live?.chunkStartOffset).toBe(5);
    expect(state.isPlaying).toBe(true);

    // Seeking back into chunk 0 switches active chunk without resetting mode.
    useAudioStore.getState().seekTo(2.5);
    await vi.waitFor(() => {
      expect(useAudioStore.getState().track?.live?.activeChunkIndex).toBe(0);
    });
    expect(useAudioStore.getState().currentTime).toBe(2.5);
  });

  it('upgrades to final WAV while preserving current timestamp and avoiding auto-replay when finished waiting', async () => {
    vi.spyOn(audioApi, 'liveChunkUrl').mockResolvedValue(
      'http://localhost:8000/api/files/9/audio/live/1?mode=full_text&mt=tok',
    );
    vi.spyOn(audioApi, 'streamUrl').mockResolvedValue(
      'http://localhost:8000/api/files/9/audio?mode=full_text&mt=tok',
    );

    // Mid-playback upgrade keeps playing at the saved global timestamp.
    await useAudioStore.getState().startLive({
      fileId: 9,
      filename: 'mid.pdf',
      mode: 'full_text',
      status: makeLiveStatus({
        ready_duration_seconds: 20,
        chunks: [
          { index: 0, duration_seconds: 8, start_offset: 0 },
          { index: 1, duration_seconds: 12, start_offset: 8 },
        ],
      }),
      autoPlay: true,
    });
    useAudioStore.getState().setProgress(11.4, 20);

    await useAudioStore.getState().upgradeLiveToFinal({
      fileId: 9,
      filename: 'mid.pdf',
      mode: 'full_text',
      durationSeconds: 20,
    });
    let st = useAudioStore.getState();
    expect(st.track?.live).toBeNull();
    expect(st.currentTime).toBeCloseTo(11.4, 2);
    expect(st.seekTarget).toBeCloseTo(11.4, 2);
    expect(st.isPlaying).toBe(true);

    // Waiting at the very end must NOT auto-replay from 0:00 after upgrade.
    useAudioStore.setState({
      track: {
        fileId: 10,
        filename: 'end.pdf',
        mode: 'full_text',
        objectUrl: 'http://localhost:8000/api/files/10/audio/live/0?mode=full_text&mt=tok',
        durationSeconds: 10,
        live: makeLiveStatus({
          ready_duration_seconds: 10,
          done: false,
          chunks: [{ index: 0, duration_seconds: 10, start_offset: 0 }],
        })
          ? {
              activeChunkIndex: 0,
              chunkStartOffset: 0,
              chunks: [{ index: 0, duration_seconds: 10, start_offset: 0 }],
              totalSegments: 2,
              completedSegments: 2,
              done: false,
              waitingForChunk: true,
              timings: [],
            }
          : null,
      },
      isPlaying: false,
      currentTime: 9.8,
      duration: 10,
    });

    await useAudioStore.getState().upgradeLiveToFinal({
      fileId: 10,
      filename: 'end.pdf',
      mode: 'full_text',
      durationSeconds: 10,
    });
    st = useAudioStore.getState();
    expect(st.track?.live).toBeNull();
    expect(st.seekTarget).toBeNull();
    expect(st.isPlaying).toBe(false);
  });
});

describe('PipelineStepper Listen now button', () => {
  it('renders Listen now only during GENERATING_AUDIO when live chunks are ready', () => {
    const baseFile: FileDetail = {
      id: 1,
      original_filename: 'book.pdf',
      file_type: 'PDF',
      category: 'DOCUMENT',
      mime_type: 'application/pdf',
      size_bytes: 1024,
      page_count: 10,
      status: 'GENERATING_AUDIO',
      error_message: null,
      created_at: new Date().toISOString(),
      extracted_text: 'Sample',
      summary: null,
      explanation: null,
      extraction_method: 'DOCUMENT_PARSE',
      embedded_image_count: 0,
      embedded_images_described: false,
      image_analysis_completed_at: null,
      full_text_edited_at: null,
      summary_generated_at: null,
      explanation_generated_at: null,
      audio_stale_modes: [],
      study_pack_stale: false,
      updated_at: null,
    };

    const withChunks = renderToStaticMarkup(
      createElement(PipelineStepper, {
        file: baseFile,
        tier: 'B',
        liveReadyChunks: 1,
        onListenLive: () => {},
      }),
    );
    expect(withChunks).toContain('Listen now');

    const noChunks = renderToStaticMarkup(
      createElement(PipelineStepper, {
        file: baseFile,
        tier: 'B',
        liveReadyChunks: 0,
        onListenLive: () => {},
      }),
    );
    expect(noChunks).not.toContain('Listen now');

    const summarizing = renderToStaticMarkup(
      createElement(PipelineStepper, {
        file: { ...baseFile, status: 'SUMMARIZING' },
        tier: 'B',
        liveReadyChunks: 2,
        onListenLive: () => {},
      }),
    );
    expect(summarizing).not.toContain('Listen now');
  });
});

describe('AudioDock cross-origin playback & scrubber state', () => {
  beforeEach(() => {
    resetAudioStore();
    vi.restoreAllMocks();
  });

  it('seekTo preserves paused state when autoPlay=false and plays by default', () => {
    useAudioStore.setState({
      track: {
        fileId: 2,
        filename: 'metamorphosis.pdf',
        mode: 'full_text',
        objectUrl: 'http://127.0.0.1:8000/api/files/2/audio?mode=full_text&mt=tok',
        durationSeconds: 6886,
      },
      isPlaying: false,
      currentTime: 10,
      duration: 6886,
    });

    useAudioStore.getState().seekTo(42, false);
    let st = useAudioStore.getState();
    expect(st.currentTime).toBe(42);
    expect(st.seekTarget).toBe(42);
    expect(st.isPlaying).toBe(false);

    useAudioStore.getState().seekTo(84);
    st = useAudioStore.getState();
    expect(st.currentTime).toBe(84);
    expect(st.isPlaying).toBe(true);
  });
});
