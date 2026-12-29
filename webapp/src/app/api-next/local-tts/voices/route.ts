import 'server-only';

import { LOCAL_TTS_VOICE_PRESETS } from '@project/shared';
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

  // The catalogue is owned by Video Ware. No external service, API token,
  // runtime process or network request is needed to list voice directions.
  return NextResponse.json(
    {
      contract: 'video-ware.local-tts.v1',
      runtimeManagedByWorker: true,
      profiles: LOCAL_TTS_VOICE_PRESETS.map(({ id, name, language }) => ({
        id,
        name,
        language,
      })),
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  );
}