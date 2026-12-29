import 'server-only';

import { MediaType, UploadStatus } from '@project/shared';
import { NextResponse } from 'next/server';
import {
  authenticateAsUser,
  createServerPocketBaseClient,
} from '@/lib/pocketbase-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function jsonError(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    { status, headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function GET(req: Request) {
  const pb = createServerPocketBaseClient();
  try {
    await authenticateAsUser(pb, req);
  } catch {
    return jsonError('Authentication required.', 401);
  }

  const workspaceId = new URL(req.url).searchParams.get('workspaceId')?.trim();
  if (!workspaceId || !/^[A-Za-z0-9_-]{1,64}$/.test(workspaceId)) {
    return jsonError('A valid workspaceId query parameter is required.', 400);
  }

  try {
    // The user's PocketBase permissions enforce workspace membership. Only
    // audio Media with a completed Upload path is returned; the worker repeats
    // all ownership, status, path, format and byte checks before reading it.
    const result = await pb.collection('Media').getList(1, 100, {
      filter: pb.filter(
        'WorkspaceRef = {:workspaceId} && mediaType = {:mediaType} && UploadRef.externalPath != "" && (UploadRef.status = {:uploaded} || UploadRef.status = {:processing} || UploadRef.status = {:ready})',
        {
          workspaceId,
          mediaType: MediaType.AUDIO,
          uploaded: UploadStatus.UPLOADED,
          processing: UploadStatus.PROCESSING,
          ready: UploadStatus.READY,
        }
      ),
      sort: '-created',
      expand: 'UploadRef',
      fields:
        'id,name,label,duration,mediaType,WorkspaceRef,expand.UploadRef.name,expand.UploadRef.externalPath',
    });

    const references = result.items.flatMap((media) => {
      const upload = media.expand?.UploadRef;
      const extension = upload?.externalPath
        ? upload.externalPath.slice(upload.externalPath.lastIndexOf('.')).toLowerCase()
        : '';
      if (
        !upload?.externalPath ||
        !['.wav', '.mp3', '.flac'].includes(extension) ||
        !Number.isFinite(media.duration) ||
        media.duration <= 0 ||
        media.duration > 30
      ) {
        return [];
      }
      const name = media.label?.trim() || media.name?.trim() || upload.name;
      return [{
        id: media.id,
        name,
        durationSeconds: media.duration,
      }];
    });

    return NextResponse.json(
      {
        contract: 'video-ware.local-tts.references.v1',
        workspaceId,
        references,
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch {
    return jsonError('Could not load audio references for this workspace.', 500);
  }
}
