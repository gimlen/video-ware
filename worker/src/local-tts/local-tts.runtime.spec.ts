import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalTtsRuntimeService } from './local-tts.runtime';
import { LocalTtsEngineError } from './local-tts.errors';
import type { ConfigService } from '@nestjs/config';

describe('LocalTtsRuntimeService', () => {
  let dataDir: string;
  let service: LocalTtsRuntimeService;

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'video-ware-tts-runtime-'));
    const config = {
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === 'localTts.dataDir') return dataDir;
        if (key === 'localTts.enabled') return true;
        if (key === 'localTts.executablePath') return path.join(dataDir, 'missing', 'llama-server.exe');
        if (key === 'localTts.modelPath') return path.join(dataDir, 'missing', 'VoxCPM2.gguf');
        if (key === 'localTts.mmprojPath') return path.join(dataDir, 'missing', 'mmproj-VoxCPM2.gguf');
        return fallback;
      }),
    };
    service = new LocalTtsRuntimeService(config as unknown as ConfigService);
  });

  afterEach(async () => {
    await service.onApplicationShutdown();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('fails with a provisioning diagnostic when the managed executable is missing', async () => {
    await expect(service.ensureReady()).rejects.toMatchObject({
      name: 'LocalTtsEngineError',
    });
    await expect(service.ensureReady()).rejects.toBeInstanceOf(LocalTtsEngineError);
  });

  it('never starts a runtime when local TTS is disabled', async () => {
    const disabledConfig = {
      get: vi.fn((key: string, fallback?: unknown) =>
        key === 'localTts.enabled' ? false : fallback
      ),
    };
    const disabled = new LocalTtsRuntimeService(disabledConfig as unknown as ConfigService);
    await expect(disabled.ensureReady()).rejects.toThrow('Local TTS is disabled');
    await disabled.onApplicationShutdown();
  });
});