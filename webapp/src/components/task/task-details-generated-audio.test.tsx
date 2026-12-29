import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskType, type Task } from '@project/shared';
import { TaskDetails } from './task-details';

const mocks = vi.hoisted(() => {
  let mediaHandler: ((event: any) => void) | null = null;
  const unsubscribe = vi.fn(async () => undefined);
  const subscribe = vi.fn(
    (
      _topic: string,
      handler: (event: any) => void
    ) => {
      mediaHandler = handler;
      return Promise.resolve(unsubscribe);
    }
  );

  return {
    pb: {
      collection: vi.fn(() => ({ subscribe })),
      filter: vi.fn((expression: string) => expression),
    },
    subscribe,
    unsubscribe,
    getMediaByUpload: vi.fn(),
    getMediaHandler: () => mediaHandler,
  };
});

vi.mock('@/lib/pocketbase-client', () => ({
  default: mocks.pb,
}));

vi.mock('@/services/media', () => ({
  MediaService: vi.fn().mockImplementation(() => ({
    getMediaByUpload: mocks.getMediaByUpload,
  })),
}));

function makeNarrationTask(): Task {
  return {
    id: 'task-voice-1',
    WorkspaceRef: 'workspace-1',
    UserRef: 'user-1',
    sourceType: 'Narration',
    sourceId: 'narration-task-1',
    type: TaskType.GENERATE_SPEECH,
    status: 'success',
    progress: 100,
    attempts: 1,
    priority: 0,
    payload: {},
    result: { uploadId: 'upload-voice-1' },
    created: '2026-12-29 08:00:00.000Z',
    updated: '2026-12-29 08:01:00.000Z',
  } as unknown as Task;
}

describe('TaskDetails generated narration media link', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMediaByUpload.mockResolvedValue(null);
  });

  it('links only the matching workspace Media record after normal ingest creates it', async () => {
    const view = render(
      <TaskDetails task={makeNarrationTask()} workspaceId="workspace-1" />
    );

    expect(
      screen.getByText(/audio Media record is still being created/i)
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(mocks.getMediaByUpload).toHaveBeenCalledWith('upload-voice-1');
    });

    const handler = mocks.getMediaHandler();
    expect(handler).toBeTypeOf('function');

    await act(async () => {
      handler?.({
        action: 'create',
        record: {
          id: 'media-from-another-workspace',
          UploadRef: 'upload-voice-1',
          WorkspaceRef: 'workspace-2',
        },
      });
    });
    expect(
      screen.queryByRole('link', { name: /view generated audio/i })
    ).not.toBeInTheDocument();

    await act(async () => {
      handler?.({
        action: 'create',
        record: {
          id: 'media-for-another-upload',
          UploadRef: 'upload-other',
          WorkspaceRef: 'workspace-1',
        },
      });
    });
    expect(
      screen.queryByRole('link', { name: /view generated audio/i })
    ).not.toBeInTheDocument();

    await act(async () => {
      handler?.({
        action: 'create',
        record: {
          id: 'media-voice-1',
          UploadRef: 'upload-voice-1',
          WorkspaceRef: 'workspace-1',
        },
      });
    });

    const link = await screen.findByRole('link', {
      name: /view generated audio/i,
    });
    expect(link).toHaveAttribute(
      'href',
      '/ws/workspace-1/media/media-voice-1'
    );

    view.unmount();
    await waitFor(() => expect(mocks.unsubscribe).toHaveBeenCalledOnce());
  });
});
