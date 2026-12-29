import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LocalTtsEngineError } from './local-tts.errors';

interface LocalTtsRuntimeManifest {
  schemaVersion: 2;
  engine: 'llama.cpp';
  version: 'v1.2.0';
  commit: string;
  backend: 'Vulkan';
  executable: string;
  executableSha256: string;
  runtimeFiles: Record<string, string>;
  builtAtUtc: string;
}

@Injectable()
export class LocalTtsRuntimeService implements OnApplicationShutdown {
  private readonly logger = new Logger(LocalTtsRuntimeService.name);
  private child?: ChildProcess;
  private startPromise?: Promise<URL>;
  private processError?: string;
  private logTail = '';
  private runtimeBackend = 'unknown';
  private runtimeLockHandle?: import('node:fs/promises').FileHandle;
  private runtimeLockPath?: string;
  private runtimeLockToken?: string;

  constructor(private readonly configService: ConfigService) {}

  private get dataDir(): string {
    return path.resolve(this.configService.get<string>('localTts.dataDir', './data/local-tts'));
  }

  private get executablePath(): string {
    return path.resolve(this.configService.get<string>('localTts.executablePath', 'llama-server'));
  }

  private get modelPath(): string {
    return path.resolve(this.configService.get<string>('localTts.modelPath', path.join(this.dataDir, 'models', 'VoxCPM2-BF16.gguf')));
  }

  private get mmprojPath(): string {
    return path.resolve(this.configService.get<string>('localTts.mmprojPath', path.join(this.dataDir, 'models', 'mmproj-VoxCPM2-BF16.gguf')));
  }

  private get baseUrl(): URL {
    return new URL('http://127.0.0.1:' + this.configService.get<number>('localTts.port', 38881));
  }

  get backend(): string {
    return this.runtimeBackend;
  }

  async ensureReady(): Promise<URL> {
    if (this.configService.get<boolean>('localTts.enabled', true) !== true) {
      throw new LocalTtsEngineError('Local TTS is disabled. Set LOCAL_TTS_ENABLED=true to enable the Video Ware runtime.');
    }
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.start().finally(() => {
      this.startPromise = undefined;
    });
    return this.startPromise;
  }

  private async start(): Promise<URL> {
    if (this.child && this.child.exitCode === null && !this.child.killed) {
      await this.waitForReady(this.child);
      return this.baseUrl;
    }
    await this.verifyProvisionedAssets();
    const logDir = path.join(this.dataDir, 'logs');
    await fs.mkdir(logDir, { recursive: true });
    const logPath = path.join(logDir, 'llama-server.log');
    await this.acquireRuntimeOwnershipLock();
    // Readiness must be tied to a successful bind by this exact child
    // process, not merely to any pre-existing listener on the configured port.
    // Truncate under the exclusive runtime lock so an old log cannot satisfy
    // the listener marker after a restart.
    try {
      await fs.writeFile(logPath, '', { flag: 'w' });
    } catch (error) {
      await this.releaseRuntimeOwnershipLock();
      throw new LocalTtsEngineError(
        'Could not prepare the managed llama-server log file: ' +
          (error instanceof Error ? error.message : String(error)),
        undefined,
        false,
        { cause: error }
      );
    }
    const gpuLayers = this.configService.get<number>('localTts.gpuLayers', 99);
    const port = this.configService.get<number>('localTts.port', 38881);
    const args = [
      '-m', this.modelPath,
      '--mmproj', this.mmprojPath,
      '--host', '127.0.0.1',
      '--port', String(port),
      '--offline',
      '--n-gpu-layers', String(gpuLayers),
      '--parallel', '1',
      '--log-verbosity', '3',
      '--log-file', logPath,
      '--log-colors', 'off',
    ];
    this.processError = undefined;
    this.logTail = '';
    this.logger.log('Starting the Video Ware-managed llama-server process.');
    let child: ChildProcess;
    try {
      child = spawn(this.executablePath, args, {
      cwd: path.dirname(this.executablePath),
      windowsHide: true,
      shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      await this.releaseRuntimeOwnershipLock();
      throw new LocalTtsEngineError('Could not launch the pinned llama-server executable: ' + (error instanceof Error ? error.message : String(error)), undefined, false, { cause: error });
    }
    this.child = child;
    child.stdout?.on('data', (chunk: Buffer) => this.captureLog('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => this.captureLog('stderr', chunk));
    child.on('error', (error) => {
      this.processError = error.message;
      this.logger.error('llama-server process error: ' + error.message);
      // Keep ownership until exit is confirmed. A spawn failure has no PID and
      // is cleaned up by stopChild(); an uncertain live process must keep lock.
    });
    child.on('exit', (code, signal) => {
      this.processError = 'llama-server exited (code=' + code + ', signal=' + signal + ').';
      if (this.child === child) this.child = undefined;
      this.logger.warn(this.processError);
      void this.releaseRuntimeOwnershipLock();
    });
    try {
      await this.waitForReady(child);
      this.logger.log('Local VoxCPM2 runtime is ready on loopback using ' + this.runtimeBackend + '.');
      return this.baseUrl;
    } catch (error) {
      await this.stopChild(child);
      await this.releaseRuntimeOwnershipLock();
      const message = error instanceof Error ? error.message : String(error);
      throw new LocalTtsEngineError(message + this.logSuffix());
    }
  }

  private async acquireRuntimeOwnershipLock(): Promise<void> {
    const journalDir = path.join(this.dataDir, 'journal');
    await fs.mkdir(journalDir, { recursive: true });
    const lockPath = path.join(journalDir, '.runtime.lock');
    const token = randomUUID();
    let handle: import('node:fs/promises').FileHandle | undefined;
    try {
      handle = await fs.open(lockPath, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() }));
      await handle.sync();
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => undefined);
        await fs.unlink(lockPath).catch(() => undefined);
      }
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        let owner = 'owner metadata unavailable';
        try { owner = await fs.readFile(lockPath, 'utf8'); } catch { /* preserve original lock error */ }
        throw new LocalTtsEngineError(
          'Another Worker process already owns the Video Ware local TTS runtime for this data directory, or a stale runtime lock requires inspection. Run only one Worker process per LOCAL_TTS_DATA_DIR. Inspect ' + lockPath + ' before any manual recovery. Lock details: ' + owner,
          409,
          false
        );
      }
      throw new LocalTtsEngineError('Could not acquire the local TTS runtime ownership lock: ' + (error instanceof Error ? error.message : String(error)), undefined, false, { cause: error });
    }
    this.runtimeLockHandle = handle;
    this.runtimeLockPath = lockPath;
    this.runtimeLockToken = token;
  }

  private async releaseRuntimeOwnershipLock(): Promise<void> {
    const handle = this.runtimeLockHandle;
    const lockPath = this.runtimeLockPath;
    const token = this.runtimeLockToken;
    this.runtimeLockHandle = undefined;
    this.runtimeLockPath = undefined;
    this.runtimeLockToken = undefined;
    if (handle) await handle.close().catch(() => undefined);
    if (!lockPath || !token) return;
    try {
      const current = JSON.parse(await fs.readFile(lockPath, 'utf8')) as { token?: string };
      if (current.token === token) await fs.unlink(lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.warn('Could not release local TTS runtime lock: ' + (error instanceof Error ? error.message : String(error)));
      }
    }
  }
  private async verifyProvisionedAssets(): Promise<void> {
    await this.assertFile(this.executablePath, 'llama-server executable');
    await this.assertFile(this.modelPath, 'VoxCPM2 BF16 model');
    await this.assertFile(this.mmprojPath, 'VoxCPM2 BF16 mmproj');
    const manifestPath = path.join(path.dirname(this.executablePath), 'runtime.manifest.json');
    let manifest: LocalTtsRuntimeManifest;
    try {
      manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as LocalTtsRuntimeManifest;
    } catch (error) {
      throw new LocalTtsEngineError('The local TTS runtime manifest is missing or unreadable at ' + manifestPath + '. Run scripts/provision-local-tts.ps1. Details: ' + (error instanceof Error ? error.message : String(error)));
    }
    const expectedCommit = this.configService.get<string>('localTts.engineCommit', '7b923e60af99239b876f33c192b736623ab573cf');
    const expectedVersion = this.configService.get<string>('localTts.engineVersion', 'v1.2.0');
    const expectedBackend = this.configService.get<string>('localTts.requiredBackend', 'Vulkan');
    if (
      manifest.schemaVersion !== 2 ||
      manifest.engine !== 'llama.cpp' ||
      manifest.version !== expectedVersion ||
      manifest.commit !== expectedCommit ||
      manifest.backend !== expectedBackend ||
      manifest.executable !== path.basename(this.executablePath) ||
      !/^[0-9a-f]{64}$/i.test(manifest.executableSha256) ||
      !manifest.runtimeFiles ||
      typeof manifest.runtimeFiles !== 'object' ||
      Array.isArray(manifest.runtimeFiles)
    ) {
      throw new LocalTtsEngineError('The provisioned llama-server manifest does not match the pinned Video Ware engine (v1.2.0, Vulkan, ' + expectedCommit + '). Re-run the provisioning script only after inspecting the existing runtime directory.');
    }

    const runtimeDir = path.dirname(this.executablePath);
    const expectedRuntimeEntries = Object.entries(manifest.runtimeFiles).map(
      ([relativePath, sha256]) => {
        const normalized = relativePath.replace(/\\/g, '/');
        if (
          !normalized ||
          normalized.startsWith('/') ||
          /^[A-Za-z]:\\//.test(normalized) ||
          normalized.split('/').some(segment => segment === '' || segment === '.' || segment === '..') ||
          !/^[0-9a-f]{64}$/i.test(sha256)
        ) {
          throw new LocalTtsEngineError(
            'The local TTS runtime manifest contains an invalid runtime file entry.'
          );
        }
        return [normalized, sha256.toLowerCase()] as const;
      }
    );

    const actualRuntimeEntries = await this.listRuntimeFiles(runtimeDir);
    const actualEntrySet = new Set(
      actualRuntimeEntries.map(filePath =>
        path.relative(runtimeDir, filePath).replace(/\\/g, '/')
      )
    );
    const expectedEntrySet = new Set(expectedRuntimeEntries.map(([relativePath]) => relativePath));
    if (
      actualEntrySet.size !== expectedEntrySet.size ||
      [...actualEntrySet].some(relativePath => !expectedEntrySet.has(relativePath))
    ) {
      throw new LocalTtsEngineError(
        'The local TTS runtime file set does not match runtime.manifest.json. The runtime may be incomplete, modified or contain unexpected files.'
      );
    }

    const actualRuntimeHashes = await Promise.all(
      actualRuntimeEntries.map(async filePath => [
        path.relative(runtimeDir, filePath).replace(/\\/g, '/'),
        await this.sha256(filePath),
      ] as const)
    );
    const runtimeHashMap = new Map(actualRuntimeHashes);
    for (const [relativePath, expectedSha256] of expectedRuntimeEntries) {
      if (runtimeHashMap.get(relativePath) !== expectedSha256) {
        throw new LocalTtsEngineError(
          'The local TTS runtime file SHA-256 does not match runtime.manifest.json: ' +
            relativePath
        );
      }
    }

    const executableRelativePath = path
      .relative(runtimeDir, this.executablePath)
      .replace(/\\/g, '/');
    if (
      executableRelativePath !== manifest.executable ||
      runtimeHashMap.get(executableRelativePath) !== manifest.executableSha256.toLowerCase()
    ) {
      throw new LocalTtsEngineError(
        'The llama-server executable SHA-256 does not match runtime.manifest.json. The runtime may be incomplete or modified.'
      );
    }

    const [modelSha256, mmprojSha256] = await Promise.all([
      this.sha256(this.modelPath),
      this.sha256(this.mmprojPath),
    ]);
    const expectedModelSha256 = this.configService.get<string>('localTts.modelSha256');
    const expectedMmprojSha256 = this.configService.get<string>('localTts.mmprojSha256');
    if (!expectedModelSha256 || modelSha256 !== expectedModelSha256.toLowerCase()) {
      throw new LocalTtsEngineError('The VoxCPM2 model SHA-256 does not match the pinned ggml-org/VoxCPM2-GGUF@7ea3060b0878d56dc14325b24daadd18de7a943c asset.');
    }
    if (!expectedMmprojSha256 || mmprojSha256 !== expectedMmprojSha256.toLowerCase()) {
      throw new LocalTtsEngineError('The VoxCPM2 mmproj SHA-256 does not match the pinned ggml-org/VoxCPM2-GGUF@7ea3060b0878d56dc14325b24daadd18de7a943c asset.');
    }
    this.runtimeBackend = manifest.backend;
  }

  private async listRuntimeFiles(runtimeDir: string): Promise<string[]> {
    const files: string[] = [];
    const manifestPath = path.join(runtimeDir, 'runtime.manifest.json');
    const visit = async (directory: string): Promise<void> => {
      const entries = await fs.readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) {
          throw new LocalTtsEngineError(
            'The local TTS runtime contains an unsupported symbolic link: ' + entryPath
          );
        }
        if (entry.isDirectory()) {
          await visit(entryPath);
          continue;
        }
        if (entry.isFile() && entryPath !== manifestPath) {
          files.push(entryPath);
          continue;
        }
        if (!entry.isFile()) {
          throw new LocalTtsEngineError(
            'The local TTS runtime contains an unsupported filesystem entry: ' + entryPath
          );
        }
      }
    };
    await visit(runtimeDir);
    return files.sort();
  }

  private async sha256(filePath: string): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(filePath)) {
      hash.update(chunk as Buffer);
    }
    return hash.digest('hex');
  }

  private async assertFile(filePath: string, label: string): Promise<void> {
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile() || stat.size <= 0) throw new Error('not a non-empty file');
    } catch (error) {
      throw new LocalTtsEngineError(
        'The local TTS ' + label + ' is missing or invalid at ' + filePath + '. Run scripts/provision-local-tts.ps1 to prepare the pinned runtime and model. Details: ' + (error instanceof Error ? error.message : String(error))
      );
    }
  }

  private async waitForReady(child: ChildProcess): Promise<void> {
    const timeoutMs = this.configService.get<number>('localTts.startupTimeoutMs', 180000);
    const deadline = Date.now() + timeoutMs;
    const logPath = path.join(this.dataDir, 'logs', 'llama-server.log');
    const listenerMarker = 'listening on ' + this.baseUrl.origin;
    let lastFailure = 'the managed process has not confirmed that it bound the expected listener';
    while (Date.now() < deadline) {
      if (
        child.exitCode !== null ||
        child.killed ||
        this.child !== child ||
        this.processError
      ) {
        throw new LocalTtsEngineError(
          this.processError || 'llama-server exited before becoming ready.'
        );
      }

      // llama.cpp v1.2.0 logs the address only after bind/listen succeeds.
      // A healthy server already running on the port is not evidence that
      // this Worker's child owns it, even if it happens to serve the same model.
      try {
        const log = await fs.readFile(logPath, 'utf8');
        if (!log.includes(listenerMarker)) {
          lastFailure = 'the managed child has not logged a successful bind for ' + this.baseUrl.origin;
          await delay(500);
          continue;
        }
      } catch (error) {
        lastFailure = 'could not read the managed runtime log: ' +
          (error instanceof Error ? error.message : String(error));
        await delay(500);
        continue;
      }

      try {
        const response = await fetch(new URL('/health', this.baseUrl), {
          method: 'GET',
          cache: 'no-store',
          signal: AbortSignal.timeout(1500),
        });
        if (!response.ok) {
          lastFailure = 'health endpoint returned HTTP ' + response.status;
        } else {
          const health = (await response.json()) as Record<string, unknown>;
          if (health.status !== 'ok') {
            lastFailure = 'health endpoint returned an unexpected status';
          } else {
            // A different local process may already be listening on the
            // configured port. Health alone is not proof that this child
            // loaded the pinned model. Verify the server's reported model
            // before accepting readiness or sending any narration text.
            const propsResponse = await fetch(new URL('/props', this.baseUrl), {
              method: 'GET',
              cache: 'no-store',
              signal: AbortSignal.timeout(1500),
            });
            if (!propsResponse.ok) {
              lastFailure = '/props returned HTTP ' + propsResponse.status;
            } else {
              const props = (await propsResponse.json()) as Record<string, unknown>;
              if (typeof props.model_path !== 'string' || !props.model_path.trim()) {
                throw new LocalTtsEngineError(
                  'The local llama-server readiness response did not include model_path in /props.'
                );
              }

              const expectedModelPath = path.resolve(this.modelPath);
              const reportedModelPath = path.resolve(props.model_path);
              const pathsMatch =
                process.platform === 'win32'
                  ? expectedModelPath.toLowerCase() === reportedModelPath.toLowerCase()
                  : expectedModelPath === reportedModelPath;
              if (!pathsMatch) {
                throw new LocalTtsEngineError(
                  'The configured local TTS port is serving a different model. Expected "' +
                    expectedModelPath +
                    '", received "' +
                    reportedModelPath +
                    '". Refusing to send narration to an unrelated process.'
                );
              }

              if (
                child.exitCode !== null ||
                child.killed ||
                this.child !== child ||
                this.processError
              ) {
                throw new LocalTtsEngineError(
                  this.processError || 'llama-server exited during readiness verification.'
                );
              }
              return;
            }
          }
        }
      } catch (error) {
        if (error instanceof LocalTtsEngineError) throw error;
        lastFailure = error instanceof Error ? error.message : String(error);
      }
      await delay(500);
    }
    throw new LocalTtsEngineError(
      'Timed out waiting for the local TTS runtime: ' + lastFailure
    );
  }

  private captureLog(source: string, chunk: Buffer): void {
    const text = chunk.toString('utf8');
    this.logTail = (this.logTail + '[' + source + '] ' + text).slice(-12000);
    this.logger.debug(text.slice(-2000).trimEnd());
  }

  private logSuffix(): string {
    return this.logTail ? '\nRecent runtime output:\n' + this.logTail.slice(-4000) : '';
  }

  private async stopChild(child: ChildProcess): Promise<void> {
    // spawn() errors occur before a PID exists; there is no process to wait for.
    if (child.pid === undefined || child.exitCode !== null) {
      await this.releaseRuntimeOwnershipLock();
      return;
    }
    await new Promise<void>((resolve, reject) => {
      let forceKillTimer: NodeJS.Timeout | undefined;
      const gracefulKillTimer = setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
        forceKillTimer = setTimeout(() => {
          if (child.exitCode === null) {
            reject(new LocalTtsEngineError(
              'The llama-server process did not exit after SIGTERM/SIGKILL. The runtime ownership lock is retained to prevent a second process from binding the same port.'
            ));
          }
        }, 2000);
      }, 5000);
      child.once('exit', () => {
        clearTimeout(gracefulKillTimer);
        if (forceKillTimer) clearTimeout(forceKillTimer);
        resolve();
      });
      child.kill('SIGTERM');
    });
    if (this.child === child) this.child = undefined;
    await this.releaseRuntimeOwnershipLock();
  }

  async onApplicationShutdown(): Promise<void> {
    const child = this.child;
    if (!child) {
      await this.releaseRuntimeOwnershipLock();
      return;
    }
    this.logger.log('Stopping the Video Ware-managed llama-server process.');
    await this.stopChild(child);
  }
}