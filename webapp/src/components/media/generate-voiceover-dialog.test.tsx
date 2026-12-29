import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Task } from '@project/shared';
import { GenerateVoiceoverDialog } from './generate-voiceover-dialog';

const mocks = vi.hoisted(() => ({
  createGenerateSpeechTask: vi.fn(),
  taskDetails: {
    task: null as unknown,
    isLoading: false,
    error: null as string | null,
  },
  pb: {
    authStore: {
      token: 'test-token',
    },
  },
}));

vi.mock('@project/shared/mutator', () => ({
  TaskMutator: vi.fn().mockImplementation(() => ({
    createGenerateSpeechTask: mocks.createGenerateSpeechTask,
  })),
}));

vi.mock('@/hooks/use-task-details', () => ({
  useTaskDetails: vi.fn(() => mocks.taskDetails),
}));

vi.mock('@/lib/pocketbase-client', () => ({
  default: mocks.pb,
}));

const voiceCatalog = {
  contract: 'autoactor.tts.v1',
  busy: false,
  profiles: [
    {
      id: 'voice-main',
      name: 'Main narrator',
      language: 'en',
    },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeTask(
  status: Task['status'],
  errorLog = ''
): Task {
  return {
    id: 'task-voice-1',
    WorkspaceRef: 'workspace-1',
    UserRef: 'user-1',
    sourceType: 'Narration',
    sourceId: 'narration-task-1',
    type: 'generate_speech',
    status,
    progress: 0,
    attempts: 1,
    priority: 0,
    payload: {},
    errorLog,
    created: '2026-12-29 08:00:00.000Z',
    updated: '2026-12-29 08:00:01.000Z',
  } as unknown as Task;
}

async function openDialog() {
  fireEvent.click(
    screen.getByRole('button', { name: /generate voice-over/i })
  );
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByLabelText(/narration text/i);
  return dialog;
}

describe('GenerateVoiceoverDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pb.authStore.token = 'test-token';
    mocks.taskDetails.task = null;
    mocks.taskDetails.isLoading = false;
    mocks.taskDetails.error = null;
    mocks.createGenerateSpeechTask.mockResolvedValue({ id: 'task-voice-1' });
    vi.mocked(fetch).mockResolvedValue(jsonResponse(voiceCatalog));
  });

  it('loads approved voices, queues a task, and follows task status changes', async () => {
    mocks.taskDetails.task = makeTask('queued');

    const view = render(
      <GenerateVoiceoverDialog workspaceId="workspace-1" userId="user-1" />
    );
    const dialog = await openDialog();

    expect(fetch).toHaveBeenCalledWith(
      '/api-next/local-tts/voices',
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        headers: { Authorization: 'Bearer test-token' },
      })
    );

    fireEvent.change(within(dialog).getByLabelText(/narration text/i), {
      target: { value: '  A short narration.  ' },
    });
    fireEvent.change(
      within(dialog).getByLabelText(/delivery instruction/i),
      {
        target: { value: 'Calm documentary delivery' },
      }
    );

    const submit = within(dialog).getByRole('button', {
      name: /generate voice-over/i,
    });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);

    expect(
      await screen.findByText('Waiting for a speech worker to start the task.')
    ).toBeInTheDocument();
    expect(mocks.createGenerateSpeechTask).toHaveBeenCalledWith(
      'workspace-1',
      'user-1',
      {
        text: 'A short narration.',
        voiceProfileId: 'voice-main',
        seed: 42,
        instruction: 'Calm documentary delivery',
      }
    );
    expect(screen.getByRole('link', { name: 'View task' })).toHaveAttribute(
      'href',
      '/ws/workspace-1/tasks/task-voice-1'
    );

    mocks.taskDetails.task = makeTask('running');
    view.rerender(
      <GenerateVoiceoverDialog workspaceId="workspace-1" userId="user-1" />
    );
    expect(
      await screen.findByText(/VoxCPM2 is generating audio/)
    ).toBeInTheDocument();

    mocks.taskDetails.task = makeTask('success');
    view.rerender(
      <GenerateVoiceoverDialog workspaceId="workspace-1" userId="user-1" />
    );
    expect(
      await screen.findByText(/Synthesis finished/)
    ).toBeInTheDocument();

    mocks.taskDetails.task = makeTask('failed', 'VoxCPM2 process failed');
    view.rerender(
      <GenerateVoiceoverDialog workspaceId="workspace-1" userId="user-1" />
    );
    expect(
      await screen.findByText('VoxCPM2 process failed')
    ).toBeInTheDocument();

    mocks.taskDetails.task = makeTask('canceled');
    view.rerender(
      <GenerateVoiceoverDialog workspaceId="workspace-1" userId="user-1" />
    );
    expect(
      await screen.findByText(/voice-over task did not complete/i)
    ).toBeInTheDocument();
  });

  it('blocks submission while AutoActor is busy', async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ ...voiceCatalog, busy: true })
    );

    render(
      <GenerateVoiceoverDialog workspaceId="workspace-1" userId="user-1" />
    );
    const dialog = await openDialog();

    fireEvent.change(within(dialog).getByLabelText(/narration text/i), {
      target: { value: 'A short narration.' },
    });

    expect(
      await within(dialog).findByText(/currently generating another voice-over/i)
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: /generate voice-over/i })
    ).toBeDisabled();
    expect(mocks.createGenerateSpeechTask).not.toHaveBeenCalled();
  });
});
