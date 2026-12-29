import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  authenticateAsUser: vi.fn(),
  filter: vi.fn(),
  collection: vi.fn(),
  getList: vi.fn(),
}));

vi.mock('server-only', () => ({}));

vi.mock('@/lib/pocketbase-server', () => ({
  createServerPocketBaseClient: () => ({
    filter: mocks.filter,
    collection: mocks.collection,
  }),
  authenticateAsUser: mocks.authenticateAsUser,
}));

function makeRequest(
  workspaceId = 'workspace-1',
  authorization = 'Bearer test-token'
): Request {
  const url = new URL('http://localhost/api-next/local-tts/references');
  if (workspaceId) url.searchParams.set('workspaceId', workspaceId);
  return new Request(url, {
    headers: authorization ? { Authorization: authorization } : {},
  });
}

describe('GET /api-next/local-tts/references', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateAsUser.mockResolvedValue(undefined);
    mocks.filter.mockImplementation((expression, bindings) => ({
      expression,
      bindings,
    }));
    mocks.collection.mockReturnValue({ getList: mocks.getList });
    mocks.getList.mockResolvedValue({ items: [] });
  });

  it('requires a valid authenticated user session before querying Media', async () => {
    mocks.authenticateAsUser.mockRejectedValueOnce(new Error('expired'));
    const unauthorized = await GET(makeRequest());
    expect(unauthorized.status).toBe(401);
    expect(await unauthorized.json()).toEqual({
      error: 'Authentication required.',
    });
    expect(mocks.getList).not.toHaveBeenCalled();

    const badWorkspace = await GET(makeRequest('../workspace'));
    expect(badWorkspace.status).toBe(400);
    expect(mocks.getList).not.toHaveBeenCalled();
  });

  it('lists only eligible workspace WAV/MP3/FLAC references and never exposes storage paths', async () => {
    mocks.getList.mockResolvedValueOnce({
      items: [
        {
          id: 'media-wav-1',
          name: 'speaker.wav',
          label: '',
          duration: 7.5,
          mediaType: 'audio',
          expand: {
            UploadRef: {
              name: 'speaker.wav',
              externalPath: 'uploads/workspace-1/upload-wav/original.wav',
            },
          },
        },
        {
          id: 'media-mp3-1',
          name: 'source-name.mp3',
          label: 'Narrator sample',
          duration: 12,
          mediaType: 'audio',
          expand: {
            UploadRef: {
              name: 'source-name.mp3',
              externalPath: 'uploads/workspace-1/upload-mp3/original.mp3',
            },
          },
        },
        {
          id: 'media-video-1',
          name: 'video.mp4',
          label: 'Video',
          duration: 12,
          mediaType: 'video',
          expand: {
            UploadRef: {
              name: 'video.mp4',
              externalPath: 'uploads/workspace-1/upload-video/original.mp4',
            },
          },
        },
        {
          id: 'media-flac-1',
          name: 'music.flac',
          label: 'Music',
          duration: 12,
          mediaType: 'audio',
          expand: {
            UploadRef: {
              name: 'music.flac',
              externalPath: 'uploads/workspace-1/upload-flac/original.flac',
            },
          },
        },
        {
          id: 'media-m4a-1',
          name: 'audio.m4a',
          label: 'Unsupported audio',
          duration: 12,
          mediaType: 'audio',
          expand: {
            UploadRef: {
              name: 'audio.m4a',
              externalPath: 'uploads/workspace-1/upload-m4a/original.m4a',
            },
          },
        },
        {
          id: 'media-long-1',
          name: 'long-sample.wav',
          label: 'Long sample',
          duration: 31,
          mediaType: 'audio',
          expand: {
            UploadRef: {
              name: 'long-sample.wav',
              externalPath: 'uploads/workspace-1/upload-long/original.wav',
            },
          },
        },
      ],
    });

    const response = await GET(makeRequest());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store, max-age=0');
    expect(await response.json()).toEqual({
      contract: 'video-ware.local-tts.references.v1',
      workspaceId: 'workspace-1',
      references: [
        {
          id: 'media-wav-1',
          name: 'speaker.wav',
          durationSeconds: 7.5,
        },
        {
          id: 'media-mp3-1',
          name: 'Narrator sample',
          durationSeconds: 12,
        },
        {
          id: 'media-flac-1',
          name: 'Music',
          durationSeconds: 12,
        },
      ],
    });

    expect(mocks.collection).toHaveBeenCalledWith('Media');
    expect(mocks.filter).toHaveBeenCalledWith(
      expect.stringContaining('WorkspaceRef = {:workspaceId}'),
      expect.objectContaining({
        workspaceId: 'workspace-1',
        mediaType: 'audio',
        uploaded: 'uploaded',
        processing: 'processing',
        ready: 'ready',
      })
    );
    expect(mocks.getList).toHaveBeenCalledWith(
      1,
      100,
      expect.objectContaining({
        sort: '-created',
        expand: 'UploadRef',
        fields: expect.stringContaining('expand.UploadRef.externalPath'),
      })
    );
  });

  it('returns a no-store error when the workspace media query fails', async () => {
    mocks.getList.mockRejectedValueOnce(new Error('PocketBase unavailable'));
    const response = await GET(makeRequest());
    expect(response.status).toBe(500);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({
      error: 'Could not load audio references for this workspace.',
    });
  });
});
