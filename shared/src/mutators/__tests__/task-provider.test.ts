import { describe, expect, it, vi } from 'vitest';
import { TaskMutator, asTaskRecordProvider } from '../task';
import { ProcessingProvider, TaskStatus, TaskType } from '../../enums';
import type { TypedPocketBase } from '../../types';
import type {
  DetectLabelsPayload,
  ProcessUploadPayload,
  RenderTimelinePayload,
} from '../../types/task-contracts';

function fakePb(existingTasks: Record<string, unknown>[] = []) {
  const create = vi.fn(async (data: object) => ({ id: 'task1', ...data }));
  const getFullList = vi.fn(async () => existingTasks);
  const pb = {
    filter: (template: string, values: Record<string, unknown>) =>
      `${template} :: ${JSON.stringify(values)}`,
    collection: (name: string) => {
      if (name !== 'Tasks') throw new Error(`unexpected collection: ${name}`);
      return { create, getFullList };
    },
  } as unknown as TypedPocketBase;
  return { pb, create, getFullList };
}

describe('asTaskRecordProvider', () => {
  it('passes through providers the Task record accepts', () => {
    expect(
      asTaskRecordProvider(ProcessingProvider.GOOGLE_VIDEO_INTELLIGENCE)
    ).toBe(ProcessingProvider.GOOGLE_VIDEO_INTELLIGENCE);
    expect(asTaskRecordProvider(ProcessingProvider.FFMPEG)).toBe(
      ProcessingProvider.FFMPEG
    );
  });

  it('drops payload-only providers and unknown values', () => {
    expect(asTaskRecordProvider(ProcessingProvider.ELEVENLABS)).toBeUndefined();
    expect(asTaskRecordProvider('something_else')).toBeUndefined();
    expect(asTaskRecordProvider(undefined)).toBeUndefined();
    expect(asTaskRecordProvider('')).toBeUndefined();
  });
});

describe('TaskMutator provider stamping', () => {
  it('createDetectLabelsTask stores the payload provider on the record', async () => {
    const { pb, create } = fakePb();
    const payload: DetectLabelsPayload = {
      mediaId: 'm1',
      fileRef: 'uploads/w1/u1/original.mp4',
      provider: ProcessingProvider.GOOGLE_VIDEO_INTELLIGENCE,
      config: { confidenceThreshold: 0.5, detectLabels: true },
    };

    await new TaskMutator(pb).createDetectLabelsTask('w1', 'u1', 'm1', payload);

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: ProcessingProvider.GOOGLE_VIDEO_INTELLIGENCE,
      }),
      expect.anything()
    );
  });

  it('createProcessUploadTask defaults the provider to ffmpeg', async () => {
    const { pb, create } = fakePb();
    const payload: ProcessUploadPayload = {
      uploadId: 'up1',
      mediaId: 'm1',
    };

    await new TaskMutator(pb).createProcessUploadTask(
      'w1',
      'u1',
      'up1',
      payload
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ provider: ProcessingProvider.FFMPEG }),
      expect.anything()
    );
  });

  it('createRenderTimelineTask honors an explicit payload provider', async () => {
    const { pb, create } = fakePb();
    const payload: RenderTimelinePayload = {
      timelineId: 'tl1',
      version: 1,
      tracks: [],
      outputSettings: {
        format: 'mp4',
        resolution: '1080p',
      } as RenderTimelinePayload['outputSettings'],
      provider: ProcessingProvider.GOOGLE_TRANSCODER,
    };

    await new TaskMutator(pb).createRenderTimelineTask(
      'w1',
      'u1',
      'tl1',
      payload
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: ProcessingProvider.GOOGLE_TRANSCODER,
      }),
      expect.anything()
    );
  });
});


describe('TaskMutator full ingest fallback', () => {
  it('reuses an existing queued full_ingest task for the same upload owner', async () => {
    const existing = {
      id: 'full-ingest-existing',
      sourceId: 'upload-1',
      type: TaskType.FULL_INGEST,
      status: TaskStatus.QUEUED,
    };
    const { pb, create, getFullList } = fakePb([existing]);
    const result = await new TaskMutator(pb).ensureFullIngestTask(
      'workspace-1', 'user-1', 'upload-1'
    );
    expect(result).toEqual({ task: existing, created: false });
    expect(getFullList).toHaveBeenCalledWith(
      expect.objectContaining({
        filter: expect.stringContaining('sourceId = {:sourceId}'),
        batch: 100,
      })
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('reuses a successful full_ingest task rather than creating duplicate work', async () => {
    const existing = {
      id: 'full-ingest-complete',
      sourceId: 'upload-1',
      type: TaskType.FULL_INGEST,
      status: TaskStatus.SUCCESS,
    };
    const { pb, create } = fakePb([existing]);
    const result = await new TaskMutator(pb).ensureFullIngestTask(
      'workspace-1', 'user-1', 'upload-1'
    );
    expect(result).toEqual({ task: existing, created: false });
    expect(create).not.toHaveBeenCalled();
  });

  it('does not hide a newer failed attempt behind an older successful task', async () => {
    const newerFailure = {
      id: 'full-ingest-newer-failed',
      sourceId: 'upload-1',
      type: TaskType.FULL_INGEST,
      status: TaskStatus.FAILED,
    };
    const olderSuccess = {
      id: 'full-ingest-older-success',
      sourceId: 'upload-1',
      type: TaskType.FULL_INGEST,
      status: TaskStatus.SUCCESS,
    };
    const { pb, create } = fakePb([newerFailure, olderSuccess]);
    const result = await new TaskMutator(pb).ensureFullIngestTask(
      'workspace-1', 'user-1', 'upload-1'
    );
    expect(result.created).toBe(true);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      sourceId: 'upload-1',
      type: TaskType.FULL_INGEST,
      status: TaskStatus.QUEUED,
    }), expect.anything());
  });
  it('creates a new full_ingest task when prior attempts failed or are absent', async () => {
    const failed = {
      id: 'full-ingest-failed',
      sourceId: 'upload-1',
      type: TaskType.FULL_INGEST,
      status: TaskStatus.FAILED,
    };
    const { pb, create } = fakePb([failed]);
    const result = await new TaskMutator(pb).ensureFullIngestTask(
      'workspace-1', 'user-1', 'upload-1'
    );
    expect(result.created).toBe(true);
    expect(result.task).toEqual(expect.objectContaining({
      id: 'task1',
      sourceId: 'upload-1',
      sourceType: 'upload',
      type: TaskType.FULL_INGEST,
      status: TaskStatus.QUEUED,
      payload: { uploadId: 'upload-1' },
      WorkspaceRef: 'workspace-1',
      UserRef: 'user-1',
    }));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      sourceId: 'upload-1',
      type: TaskType.FULL_INGEST,
      status: TaskStatus.QUEUED,
    }), expect.anything());
  });
});
