import { describe, expect, it } from 'vitest';
import { TaskType, type Task } from '@project/shared';
import { generatedAudioUploadId } from './task-format';

function makeTask(overrides: Partial<Task>): Task {
  return {
    id: 'task-1',
    sourceType: 'Narration',
    sourceId: 'narration-task-1',
    type: TaskType.GENERATE_SPEECH,
    status: 'success',
    progress: 100,
    attempts: 1,
    priority: 0,
    payload: {},
    created: '2026-12-29 08:00:00.000Z',
    updated: '2026-12-29 08:01:00.000Z',
    collectionId: 'tasks',
    collectionName: 'Tasks',
    ...overrides,
  } as Task;
}

describe('generatedAudioUploadId', () => {
  it('returns the Upload ID from a completed narration task', () => {
    expect(
      generatedAudioUploadId(
        makeTask({ result: { uploadId: 'upload-voice-1' } as Task['result'] })
      )
    ).toBe('upload-voice-1');
  });

  it('does not interpret other task results as narration Uploads', () => {
    expect(
      generatedAudioUploadId(
        makeTask({
          type: TaskType.PROCESS_UPLOAD,
          result: { uploadId: 'unrelated-upload' } as Task['result'],
        })
      )
    ).toBeNull();
  });

  it('returns null when the narration result has no usable Upload ID', () => {
    expect(
      generatedAudioUploadId(
        makeTask({ result: { uploadId: '' } as Task['result'] })
      )
    ).toBeNull();
    expect(generatedAudioUploadId(makeTask({ result: undefined }))).toBeNull();
  });
});
