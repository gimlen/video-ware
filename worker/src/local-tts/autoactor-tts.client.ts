import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';

export interface AutoActorVoiceProfile {
  id: string;
  name: string;
  language: string;
  audition_status: string;
  asset_status: string;
}

export interface AutoActorSynthesisRequest {
  requestId: string;
  text: string;
  voiceProfileId: string;
  seed: number;
  instruction?: string;
  generationParameters?: {
    steps?: number;
    timesteps?: number;
    cfg?: number;
    temperature?: number;
  };
}

export interface AutoActorSynthesisResult {
  audio: Buffer;
  audioSha256: string;
  requestId: string;
  voiceProfileId: string;
  durationSeconds: number;
  sampleRateHz: number;
  channels: number;
  bitDepth: number;
  elapsedSeconds?: number;
  rtf?: number;
  adapter?: string;
  adapterVersion?: string;
  model?: string;
  modelRevision?: string;
  runtime?: string;
  runtimeRevision?: string;
  backend?: string;
  referenceSha256: string;
}

export class AutoActorTtsClientError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
    options?: ErrorOptions,
    readonly retryable = false
  ) {
    super(message, options);
    this.name = 'AutoActorTtsClientError';
  }
}

const MAX_AUDIO_BYTES = 512 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

@Injectable()
export class AutoActorTtsClient {
  constructor(private readonly configService: ConfigService) {}

  private get enabled(): boolean {
    return this.configService.get<boolean>('autoActorTts.enabled', false);
  }

  private get timeoutMs(): number {
    return this.configService.get<number>('autoActorTts.timeoutMs', 1_000_000);
  }

  private get token(): string | undefined {
    return this.configService.get<string>('autoActorTts.apiToken') || undefined;
  }

  private get baseUrl(): URL {
    if (!this.enabled) {
      throw new AutoActorTtsClientError(
        'Local narration is disabled. Set AUTOACTOR_TTS_ENABLED=true to enable AutoActor.'
      );
    }
    const raw = this.configService.get<string>(
      'autoActorTts.baseUrl',
      'http://127.0.0.1:8765'
    );
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch (error) {
      throw new AutoActorTtsClientError(
        'AUTOACTOR_TTS_BASE_URL must be a valid HTTP(S) URL.',
        undefined,
        { cause: error }
      );
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new AutoActorTtsClientError(
        'AUTOACTOR_TTS_BASE_URL must use HTTP or HTTPS.'
      );
    }
    if (parsed.username || parsed.password) {
      throw new AutoActorTtsClientError(
        'Do not put credentials in AUTOACTOR_TTS_BASE_URL; use AUTOACTOR_TTS_API_TOKEN.'
      );
    }
    if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) && !this.token) {
      throw new AutoActorTtsClientError(
        'AUTOACTOR_TTS_API_TOKEN is required when AutoActor is not addressed through loopback.'
      );
    }
    return parsed;
  }

  private endpoint(path: string): URL {
    const url = this.baseUrl;
    const basePath = url.pathname.endsWith('/')
      ? url.pathname.slice(0, -1)
      : url.pathname;
    url.pathname = `${basePath}${path}`;
    url.search = '';
    url.hash = '';
    return url;
  }

  private headers(json = false): Record<string, string> {
    const headers: Record<string, string> = {};
    if (json) {
      headers['Content-Type'] = 'application/json';
      headers['X-AutoActor-Request'] = '1';
    }
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    return headers;
  }

  async health(): Promise<{
    status: string;
    ttsConfigured: boolean;
    manifestAvailable: boolean;
    busy: boolean;
  }> {
    const response = await this.request(
      this.endpoint('/api/tts/health'),
      { method: 'GET', headers: this.headers() }
    );
    const value = (await response.json()) as Record<string, unknown>;
    if (value.contract !== 'autoactor.tts.v1' || value.status !== 'ok') {
      throw new AutoActorTtsClientError(
        'AutoActor returned an incompatible TTS health response.'
      );
    }
    return {
      status: String(value.status),
      ttsConfigured: value.tts_configured === true,
      manifestAvailable: value.manifest_available === true,
      busy: value.busy === true,
    };
  }

  async listProfiles(): Promise<AutoActorVoiceProfile[]> {
    const response = await this.request(
      this.endpoint('/api/tts/catalog'),
      { method: 'GET', headers: this.headers() }
    );
    const value = (await response.json()) as Record<string, unknown>;
    if (value.contract !== 'autoactor.tts.v1' || !Array.isArray(value.profiles)) {
      throw new AutoActorTtsClientError(
        'AutoActor returned an incompatible voice catalog response.'
      );
    }
    return value.profiles.filter(
      (profile): profile is AutoActorVoiceProfile =>
        !!profile &&
        typeof profile === 'object' &&
        typeof (profile as AutoActorVoiceProfile).id === 'string' &&
        typeof (profile as AutoActorVoiceProfile).name === 'string' &&
        (profile as AutoActorVoiceProfile).audition_status === 'usable' &&
        (profile as AutoActorVoiceProfile).asset_status === 'available'
    );
  }

  async synthesize(
    request: AutoActorSynthesisRequest
  ): Promise<AutoActorSynthesisResult> {
    if (!request.requestId || !/^[A-Za-z0-9_-]{1,64}$/.test(request.requestId)) {
      throw new AutoActorTtsClientError('The synthesis request ID is invalid.');
    }
    const response = await this.request(
      this.endpoint('/api/tts/synthesize'),
      {
        method: 'POST',
        headers: this.headers(true),
        body: JSON.stringify({
          contract: 'autoactor.tts.v1',
          request_id: request.requestId,
          text: request.text,
          voice_profile_id: request.voiceProfileId,
          seed: request.seed,
          ...(request.instruction !== undefined
            ? { instruction: request.instruction }
            : {}),
          ...(request.generationParameters
            ? { generation_parameters: request.generationParameters }
            : {}),
        }),
      }
    );

    const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim();
    if (contentType !== 'audio/wav') {
      throw new AutoActorTtsClientError(
        `AutoActor returned unexpected content type: ${contentType || 'missing'}.`
      );
    }
    if (response.headers.get('x-autoactor-contract') !== 'autoactor.tts.v1') {
      throw new AutoActorTtsClientError(
        'AutoActor response is missing the expected TTS contract version.'
      );
    }
    if (response.headers.get('x-autoactor-request-id') !== request.requestId) {
      throw new AutoActorTtsClientError(
        'AutoActor response request ID does not match the submitted request.'
      );
    }

    const declaredProfileId = response.headers.get(
      'x-autoactor-voice-profile-id'
    );
    if (declaredProfileId !== request.voiceProfileId) {
      throw new AutoActorTtsClientError(
        'AutoActor response voice profile ID does not match the submitted request.'
      );
    }
    const referenceSha256 = response.headers
      .get('x-autoactor-reference-sha256')
      ?.toUpperCase();
    if (!referenceSha256 || !/^[0-9A-F]{64}$/.test(referenceSha256)) {
      throw new AutoActorTtsClientError(
        'AutoActor response is missing a valid reference WAV SHA-256.'
      );
    }

    const audio = await this.readBoundedBody(response);
    const metadata = inspectPcm16Mono48kWav(audio);
    const audioSha256 = createHash('sha256').update(audio).digest('hex').toUpperCase();
    const declaredSha = response.headers.get('x-autoactor-audio-sha256')?.toUpperCase();
    if (!declaredSha || declaredSha !== audioSha256) {
      throw new AutoActorTtsClientError(
        'AutoActor WAV SHA-256 does not match its response metadata.'
      );
    }

    const declaredRate = this.headerNumber(response, 'x-autoactor-sample-rate');
    const declaredChannels = this.headerNumber(response, 'x-autoactor-channels');
    const declaredBits = this.headerNumber(response, 'x-autoactor-bit-depth');
    const declaredDuration = this.headerNumber(response, 'x-autoactor-duration-seconds');
    if (
      declaredRate !== metadata.sampleRateHz ||
      declaredChannels !== metadata.channels ||
      declaredBits !== metadata.bitDepth ||
      declaredDuration === undefined ||
      Math.abs(declaredDuration - metadata.durationSeconds) > 0.02
    ) {
      throw new AutoActorTtsClientError(
        'AutoActor WAV metadata does not match the actual PCM stream.'
      );
    }

    return {
      audio,
      audioSha256,
      requestId: request.requestId,
      voiceProfileId: declaredProfileId,
      durationSeconds: metadata.durationSeconds,
      sampleRateHz: metadata.sampleRateHz,
      channels: metadata.channels,
      bitDepth: metadata.bitDepth,
      elapsedSeconds: this.headerNumber(response, 'x-autoactor-elapsed-seconds'),
      rtf: this.headerNumber(response, 'x-autoactor-rtf'),
      adapter: response.headers.get('x-autoactor-adapter') || undefined,
      adapterVersion:
        response.headers.get('x-autoactor-adapter-version') || undefined,
      model: response.headers.get('x-autoactor-model') || undefined,
      modelRevision:
        response.headers.get('x-autoactor-model-revision') || undefined,
      runtime: response.headers.get('x-autoactor-runtime') || undefined,
      runtimeRevision:
        response.headers.get('x-autoactor-runtime-revision') || undefined,
      backend: response.headers.get('x-autoactor-backend') || undefined,
      referenceSha256,
    };
  }

  private async request(url: URL, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new AutoActorTtsClientError(
        `AutoActor request failed or timed out. The request outcome may be unknown; retry only with the same task ID. Details: ${error instanceof Error ? error.message : String(error)}`,
        undefined,
        { cause: error },
        true
      );
    }

    if (!response.ok) {
      const body = (await response.text()).slice(0, 2_000);
      const retryable =
        response.headers.get('x-autoactor-retryable')?.toLowerCase() === 'true';
      throw new AutoActorTtsClientError(
        `AutoActor returned HTTP ${response.status}: ${body}`,
        response.status,
        undefined,
        retryable
      );
    }
    return response;
  }

  private async readBoundedBody(response: Response): Promise<Buffer> {
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_AUDIO_BYTES) {
      throw new AutoActorTtsClientError('AutoActor WAV exceeds the 512 MiB size limit.');
    }
    if (!response.body) {
      throw new AutoActorTtsClientError('AutoActor response body is empty.');
    }

    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.length;
        if (total > MAX_AUDIO_BYTES) {
          await reader.cancel();
          throw new AutoActorTtsClientError(
            'AutoActor WAV exceeds the 512 MiB size limit.'
          );
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock();
    }
    if (total === 0) {
      throw new AutoActorTtsClientError('AutoActor response body is empty.');
    }
    return Buffer.concat(chunks, total);
  }

  private headerNumber(response: Response, name: string): number | undefined {
    const raw = response.headers.get(name);
    if (raw === null || raw.trim() === '') return undefined;
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  }
}

export interface PcmWavMetadata {
  durationSeconds: number;
  sampleRateHz: number;
  channels: number;
  bitDepth: number;
}

export function inspectPcm16Mono48kWav(buffer: Buffer): PcmWavMetadata {
  if (
    buffer.length < 44 ||
    buffer.toString('ascii', 0, 4) !== 'RIFF' ||
    buffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new AutoActorTtsClientError('AutoActor did not return a valid RIFF/WAVE file.');
  }
  const riffEnd = buffer.readUInt32LE(4) + 8;
  if (riffEnd > buffer.length || riffEnd < 44) {
    throw new AutoActorTtsClientError('AutoActor returned a truncated RIFF/WAVE file.');
  }

  let offset = 12;
  let sampleRateHz: number | undefined;
  let channels: number | undefined;
  let bitDepth: number | undefined;
  let audioFormat: number | undefined;
  let dataBytes: number | undefined;

  while (offset + 8 <= riffEnd) {
    const chunkName = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkSize;
    if (chunkEnd > riffEnd) {
      throw new AutoActorTtsClientError('AutoActor returned a truncated WAV chunk.');
    }
    if (chunkName === 'fmt ') {
      if (chunkSize < 16) {
        throw new AutoActorTtsClientError('AutoActor returned an invalid WAV fmt chunk.');
      }
      audioFormat = buffer.readUInt16LE(chunkStart);
      channels = buffer.readUInt16LE(chunkStart + 2);
      sampleRateHz = buffer.readUInt32LE(chunkStart + 4);
      bitDepth = buffer.readUInt16LE(chunkStart + 14);
    } else if (chunkName === 'data') {
      dataBytes = chunkSize;
    }
    offset = chunkEnd + (chunkSize % 2);
  }

  if (
    audioFormat !== 1 ||
    channels !== 1 ||
    sampleRateHz !== 48_000 ||
    bitDepth !== 16 ||
    !dataBytes ||
    dataBytes <= 0 ||
    dataBytes % 2 !== 0
  ) {
    throw new AutoActorTtsClientError(
      'AutoActor WAV must be uncompressed PCM16 mono at 48000 Hz.'
    );
  }
  return {
    durationSeconds: dataBytes / (sampleRateHz * channels * (bitDepth / 8)),
    sampleRateHz,
    channels,
    bitDepth,
  };
}
