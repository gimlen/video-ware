import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalTtsRuntimeService } from './local-tts.runtime';
import { LocalTtsEngineError } from './local-tts.errors';
import type { ConfigService } from '@nestjs/config';

const ENGINE_COMMIT = '7b923e60af99239b876f33c192b736623ab573cf';
const MODEL_SHA256 = '64443012f0818a4397af4834d0203414103f97b2f8d3508f34a77f750d796eb8';
const MMPROJ_SHA256 = '2d0be367461d11e12a8544487491936a8f1d61d70d5313bb25dd50a4693be2ee';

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
        if (key === 'localTts.modelPath') return path.join(dataDir, 'missing', 'VoxCPM2-BF16.gguf');
        if (key === 'localTts.mmprojPath') return path.join(dataDir, 'missing', 'mmproj-VoxCPM2-BF16.gguf');
        if (key === 'localTts.engineCommit') return ENGINE_COMMIT;
        if (key === 'localTts.engineVersion') return 'v1.2.0';
        if (key === 'localTts.requiredBackend') return 'Vulkan';
        if (key === 'localTts.startupTimeoutMs') return 1;
        if (key === 'localTts.modelSha256') return MODEL_SHA256;
        if (key === 'localTts.mmprojSha256') return MMPROJ_SHA256;
        return fallback;
      }),
    };
    service = new LocalTtsRuntimeService(config as unknown as ConfigService);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await service.onApplicationShutdown();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('fails with a provisioning diagnostic when the managed executable is missing', async () => {
    await expect(service.ensureReady()).rejects.toMatchObject({
      name: 'LocalTtsEngineError',
    });
    await expect(service.ensureReady()).rejects.toBeInstanceOf(LocalTtsEngineError);
  });

  async function writeManagedListenerLog(): Promise<void> {
    const logDir = path.join(dataDir, 'logs');
    await mkdir(logDir, { recursive: true });
    await writeFile(
      path.join(logDir, 'llama-server.log'),
      'main: listening on http://127.0.0.1:38881\\n'
    );
  }

  it('verifies /props reports the model managed by this Worker before accepting readiness', async () => {
    const child = { exitCode: null, killed: false };
    const internals = service as unknown as {
      child?: typeof child;
      processError?: string;
      waitForReady(value: typeof child): Promise<void>;
    };
    internals.child = child;
    await writeManagedListenerLog();
    const expectedModelPath = path.join(dataDir, 'missing', 'VoxCPM2-BF16.gguf');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ model_path: expectedModelPath }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    vi.stubGlobal('fetch', fetchMock);

    await internals.waitForReady(child);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toBe('http://127.0.0.1:38881/health');
    expect(String(fetchMock.mock.calls[1][0])).toBe('http://127.0.0.1:38881/props');
  });

  it('does not trust an unrelated healthy listener before the managed child binds its port', async () => {
    const child = { exitCode: null, killed: false };
    const internals = service as unknown as {
      child?: typeof child;
      processError?: string;
      waitForReady(value: typeof child): Promise<void>;
    };
    internals.child = child;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(internals.waitForReady(child)).rejects.toThrow(
      'Timed out waiting for the local TTS runtime'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a healthy process on the local port when it serves a different model', async () => {
    const child = { exitCode: null, killed: false };
    const internals = service as unknown as {
      child?: typeof child;
      processError?: string;
      waitForReady(value: typeof child): Promise<void>;
    };
    internals.child = child;
    await writeManagedListenerLog();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        model_path: path.join(dataDir, 'other-model.gguf'),
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(internals.waitForReady(child)).rejects.toThrow(
      'Refusing to send narration to an unrelated process'
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects a provisioned model whose SHA-256 differs from the pinned HF asset', async () => {
    const runtimeDir = path.join(dataDir, 'runtime');
    const modelsDir = path.join(dataDir, 'models');
    await mkdir(runtimeDir, { recursive: true });
    await mkdir(modelsDir, { recursive: true });
    const executablePath = path.join(runtimeDir, 'llama-server.exe');
    const modelPath = path.join(modelsDir, 'VoxCPM2-BF16.gguf');
    const mmprojPath = path.join(modelsDir, 'mmproj-VoxCPM2-BF16.gguf');
    const executable = Buffer.from('fake-executable');
    await writeFile(executablePath, executable);
    await writeFile(modelPath, Buffer.from('wrong-model-bytes'));
    await writeFile(mmprojPath, Buffer.from('wrong-mmproj-bytes'));
    const executableSha256 = createHash('sha256').update(executable).digest('hex');
    await writeFile(
      path.join(runtimeDir, 'runtime.manifest.json'),
      JSON.stringify({
        schemaVersion: 2,
        engine: 'llama.cpp',
        version: 'v1.2.0',
        commit: ENGINE_COMMIT,
        backend: 'Vulkan',
        executable: 'llama-server.exe',
        executableSha256,
        runtimeFiles: { 'llama-server.exe': executableSha256 },
        builtAtUtc: new Date().toISOString(),
      })
    );
    const config = {
      get: vi.fn((key: string, fallback?: unknown) => {
        const values: Record<string, unknown> = {
          'localTts.enabled': true,
          'localTts.dataDir': dataDir,
          'localTts.executablePath': executablePath,
          'localTts.modelPath': modelPath,
          'localTts.mmprojPath': mmprojPath,
          'localTts.engineCommit': ENGINE_COMMIT,
          'localTts.engineVersion': 'v1.2.0',
          'localTts.requiredBackend': 'Vulkan',
          'localTts.modelSha256': MODEL_SHA256,
          'localTts.mmprojSha256': MMPROJ_SHA256,
        };
        return values[key] ?? fallback;
      }),
    };
    const guarded = new LocalTtsRuntimeService(config as unknown as ConfigService);
    await expect(guarded.ensureReady()).rejects.toThrow('model SHA-256');
    await guarded.onApplicationShutdown();
  });

  it('rejects a modified runtime DLL even when the executable hash is unchanged', async () => {
    const runtimeDir = path.join(dataDir, 'runtime');
    const modelsDir = path.join(dataDir, 'models');
    await mkdir(runtimeDir, { recursive: true });
    await mkdir(modelsDir, { recursive: true });

    const executablePath = path.join(runtimeDir, 'llama-server.exe');
    const dllPath = path.join(runtimeDir, 'ggml-vulkan.dll');
    const modelPath = path.join(modelsDir, 'VoxCPM2-BF16.gguf');
    const mmprojPath = path.join(modelsDir, 'mmproj-VoxCPM2-BF16.gguf');

    const executable = Buffer.from('fake-executable');
    const dll = Buffer.from('fake-vulkan-dll');
    const model = Buffer.from('model-fixture');
    const mmproj = Buffer.from('mmproj-fixture');
    await writeFile(executablePath, executable);
    await writeFile(dllPath, dll);
    await writeFile(modelPath, model);
    await writeFile(mmprojPath, mmproj);

    const executableSha256 = createHash('sha256').update(executable).digest('hex');
    const dllSha256 = createHash('sha256').update(dll).digest('hex');
    await writeFile(
      path.join(runtimeDir, 'runtime.manifest.json'),
      JSON.stringify({
        schemaVersion: 2,
        engine: 'llama.cpp',
        version: 'v1.2.0',
        commit: ENGINE_COMMIT,
        backend: 'Vulkan',
        executable: 'llama-server.exe',
        executableSha256,
        runtimeFiles: {
          'llama-server.exe': executableSha256,
          'ggml-vulkan.dll': dllSha256,
        },
        builtAtUtc: new Date().toISOString(),
      })
    );

    const config = {
      get: vi.fn((key: string, fallback?: unknown) => {
        const values: Record<string, unknown> = {
          'localTts.enabled': true,
          'localTts.dataDir': dataDir,
          'localTts.executablePath': executablePath,
          'localTts.modelPath': modelPath,
          'localTts.mmprojPath': mmprojPath,
          'localTts.engineCommit': ENGINE_COMMIT,
          'localTts.engineVersion': 'v1.2.0',
          'localTts.requiredBackend': 'Vulkan',
          'localTts.modelSha256': createHash('sha256').update(model).digest('hex'),
          'localTts.mmprojSha256': createHash('sha256').update(mmproj).digest('hex'),
        };
        return values[key] ?? fallback;
      }),
    };
    const guarded = new LocalTtsRuntimeService(config as unknown as ConfigService);

    const internals = guarded as unknown as {
      verifyProvisionedAssets(): Promise<void>;
    };
    await internals.verifyProvisionedAssets();

    await writeFile(dllPath, Buffer.from('tampered-vulkan-dll'));
    await expect(internals.verifyProvisionedAssets()).rejects.toThrow(
      'local TTS runtime file SHA-256 does not match runtime.manifest.json'
    );
    await guarded.onApplicationShutdown();
  });

  it('refuses a second Worker process that tries to own the same runtime data directory', async () => {
    const runtimeDir = path.join(dataDir, 'runtime');
    const modelsDir = path.join(dataDir, 'models');
    const journalDir = path.join(dataDir, 'journal');
    await mkdir(runtimeDir, { recursive: true });
    await mkdir(modelsDir, { recursive: true });
    await mkdir(journalDir, { recursive: true });
    const executablePath = path.join(runtimeDir, 'llama-server.exe');
    const modelPath = path.join(modelsDir, 'VoxCPM2-BF16.gguf');
    const mmprojPath = path.join(modelsDir, 'mmproj-VoxCPM2-BF16.gguf');
    const executable = Buffer.from('fake-executable');
    const model = Buffer.from('model-fixture');
    const mmproj = Buffer.from('mmproj-fixture');
    await writeFile(executablePath, executable);
    await writeFile(modelPath, model);
    await writeFile(mmprojPath, mmproj);
    await writeFile(
      path.join(runtimeDir, 'runtime.manifest.json'),
      JSON.stringify({
        schemaVersion: 2, engine: 'llama.cpp', version: 'v1.2.0',
        commit: ENGINE_COMMIT, backend: 'Vulkan', executable: 'llama-server.exe',
        executableSha256: createHash('sha256').update(executable).digest('hex'),
        runtimeFiles: {
          'llama-server.exe': createHash('sha256').update(executable).digest('hex'),
        },
        builtAtUtc: new Date().toISOString(),
      })
    );
    const lockPath = path.join(journalDir, '.runtime.lock');
    await writeFile(lockPath, JSON.stringify({ pid: 12345, token: 'another-worker', startedAt: new Date().toISOString() }));
    const config = {
      get: vi.fn((key: string, fallback?: unknown) => {
        const values: Record<string, unknown> = {
          'localTts.enabled': true,
          'localTts.dataDir': dataDir,
          'localTts.executablePath': executablePath,
          'localTts.modelPath': modelPath,
          'localTts.mmprojPath': mmprojPath,
          'localTts.engineCommit': ENGINE_COMMIT,
          'localTts.engineVersion': 'v1.2.0',
          'localTts.requiredBackend': 'Vulkan',
          'localTts.modelSha256': createHash('sha256').update(model).digest('hex'),
          'localTts.mmprojSha256': createHash('sha256').update(mmproj).digest('hex'),
        };
        return values[key] ?? fallback;
      }),
    };
    const guarded = new LocalTtsRuntimeService(config as unknown as ConfigService);
    await expect(guarded.ensureReady()).rejects.toMatchObject({ statusCode: 409, retryable: false });
    await expect(guarded.ensureReady()).rejects.toThrow('one Worker process per LOCAL_TTS_DATA_DIR');
    await guarded.onApplicationShutdown();
    expect(await import('node:fs/promises').then((fs) => fs.readFile(lockPath, 'utf8'))).toContain('another-worker');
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