import 'server-only';

import { NextResponse } from 'next/server';
import {
  authenticateAsUser,
  createServerPocketBaseClient,
} from '@/lib/pocketbase-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function jsonError(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}

function getAutoActorConfig(): { baseUrl: URL; token?: string } {
  if (process.env.AUTOACTOR_TTS_ENABLED !== 'true') {
    throw new Error('Local AutoActor TTS is disabled on the server.');
  }

  const rawUrl =
    process.env.AUTOACTOR_TTS_BASE_URL || 'http://127.0.0.1:8765';
  let baseUrl: URL;
  try {
    baseUrl = new URL(rawUrl);
  } catch {
    throw new Error('AUTOACTOR_TTS_BASE_URL is not a valid URL.');
  }

  if (!['http:', 'https:'].includes(baseUrl.protocol)) {
    throw new Error('AUTOACTOR_TTS_BASE_URL must use HTTP or HTTPS.');
  }
  if (baseUrl.username || baseUrl.password) {
    throw new Error('Credentials must not be embedded in AUTOACTOR_TTS_BASE_URL.');
  }

  const token = process.env.AUTOACTOR_TTS_API_TOKEN || undefined;
  if (!LOOPBACK_HOSTS.has(baseUrl.hostname.toLowerCase()) && !token) {
    throw new Error(
      'AUTOACTOR_TTS_API_TOKEN is required when AutoActor is not addressed through loopback.'
    );
  }

  return { baseUrl, token };
}

async function fetchJson(url: URL, token?: string): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw new Error(
      `AutoActor is unavailable: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (!response.ok) {
    const body = (await response.text()).slice(0, 1000);
    throw new Error(`AutoActor returned HTTP ${response.status}: ${body}`);
  }
  const value = (await response.json()) as Record<string, unknown>;
  return value;
}

export async function GET(req: Request) {
  const pb = createServerPocketBaseClient();
  try {
    await authenticateAsUser(pb, req);
  } catch {
    return jsonError('Authentication required.', 401);
  }

  let config: ReturnType<typeof getAutoActorConfig>;
  try {
    config = getAutoActorConfig();
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : 'AutoActor configuration error.',
      503
    );
  }

  const healthUrl = new URL(config.baseUrl);
  const basePath = healthUrl.pathname.endsWith('/')
    ? healthUrl.pathname.slice(0, -1)
    : healthUrl.pathname;
  healthUrl.pathname = `${basePath}/api/tts/health`;
  healthUrl.search = '';
  healthUrl.hash = '';

  const catalogUrl = new URL(config.baseUrl);
  catalogUrl.pathname = `${basePath}/api/tts/catalog`;
  catalogUrl.search = '';
  catalogUrl.hash = '';

  try {
    const [health, catalog] = await Promise.all([
      fetchJson(healthUrl, config.token),
      fetchJson(catalogUrl, config.token),
    ]);

    if (
      health.contract !== 'autoactor.tts.v1' ||
      health.status !== 'ok' ||
      catalog.contract !== 'autoactor.tts.v1' ||
      !Array.isArray(catalog.profiles)
    ) {
      return jsonError('AutoActor returned an unsupported local TTS contract.', 502);
    }
    if (health.tts_configured !== true || health.manifest_available !== true) {
      return jsonError('AutoActor is reachable, but VoxCPM2 or the voice catalog is not configured.', 503);
    }

    const profiles = catalog.profiles
      .filter(
        (profile): profile is Record<string, unknown> =>
          !!profile && typeof profile === 'object'
      )
      .filter(
        profile =>
          profile.audition_status === 'usable' &&
          profile.asset_status === 'available' &&
          typeof profile.id === 'string' &&
          typeof profile.name === 'string'
      )
      .map(profile => ({
        id: profile.id,
        name: profile.name,
        language: typeof profile.language === 'string' ? profile.language : '',
      }));

    return NextResponse.json(
      {
        contract: 'autoactor.tts.v1',
        busy: health.busy === true,
        profiles,
      },
      {
        headers: {
          'Cache-Control': 'no-store, max-age=0',
        },
      }
    );
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : 'Failed to read AutoActor voice catalog.',
      503
    );
  }
}
