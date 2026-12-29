import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LocalTtsEngineError } from './local-tts.errors';

@Injectable()
export class LocalTtsRuntimeService implements OnApplicationShutdown {
  private readonly logger = new Logger(LocalTtsRuntimeService.name);
  private child?: ChildProcess;
  private startPromise?: Promise<URL>;
  private processError?: string;
  private logTail = '';

  constructor(private readonly configService: ConfigService) {}

  private get dataDir(): string {
    return path.resolve(this.configService.get<string>('localTts.dataDir', './data/local-tts'));
  }

  private get executablePath(): string {
    return path.resolve(this.configService.get<string>('localTts.executablePath', 'llama-server'));
  }

  private get modelPath(): string {
    return path.resolve(this.configService.get<string>('localTts.modelPath', path.join(this.dataDir, 'models', 'VoxCPM2.gguf')));
  }

  private get mmprojPath(): string {
    return path.resolve(this.configService.get<string>('localTts.mmprojPath', path.join(this.dataDir, 'models', 'mmproj-VoxCPM2.gguf')));
  }

  private get baseUrl(): URL {
    return new URL('http://127.0.0.1:' + this.configService.get<number>('localTts.port', 38881));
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
    await this.assertFile(this.executablePath, 'llama-server executable');
    await this.assertFile(this.modelPath, 'VoxCPM2 model');
    await this.assertFile(this.mmprojPath, 'VoxCPM2 mmproj');
    const logDir = path.join(this.dataDir, 'logs');
    await fs.mkdir(logDir, { recursive: true });
    const logPath = path.join(logDir, 'llama-server.log');
    const gpuLayers = this.configService.get<number>('localTts.gpuLayers', 99);
    const port = this.configService.get<number>('localTts.port', 38881);
    const args = [
      '-m', this.modelPath,
      '--mmproj', this.mmprojPath,
      '--host', '127.0.0.1',
      '--port', String(port),
      '--n-gpu-layers', String(gpuLayers),
      '--parallel', '1',
      '--log-file', logPath,
      '--log-colors', 'off',
    ];
    this.processError = undefined;
    this.logTail = '';
    this.logger.log('Starting the Video Ware-managed llama-server process.');
    const child = spawn(this.executablePath, args, {
      cwd: path.dirname(this.executablePath),
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stdout?.on('data', (chunk: Buffer) => this.captureLog('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => this.captureLog('stderr', chunk));
    child.on('error', (error) => {
      this.processError = error.message;
      this.logger.error('llama-server process error: ' + error.message);
    });
    child.on('exit', (code, signal) => {
      this.processError = 'llama-server exited (code=' + code + ', signal=' + signal + ').';
      if (this.child === child) this.child = undefined;
      this.logger.warn(this.processError);
    });
    try {
      await this.waitForReady(child);
      this.logger.log('Local VoxCPM2 runtime is ready on loopback.');
      return this.baseUrl;
    } catch (error) {
      await this.stopChild(child);
      const message = error instanceof Error ? error.message : String(error);
      throw new LocalTtsEngineError(message + this.logSuffix());
    }
  }

  private async assertFile(filePath: string, label: string): Promise<void> {
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile() || stat.size <= 0) throw new Error('not a non-empty file');
    } catch (error) {
      throw new LocalTtsEngineError(
        'The local TTS ' + label + ' is missing or invalid at ' + filePath + '. Provision the runtime and model in the Video Ware data directory. Details: ' + (error instanceof Error ? error.message : String(error))
      );
    }
  }

  private async waitForReady(child: ChildProcess): Promise<void> {
    const timeoutMs = this.configService.get<number>('localTts.startupTimeoutMs', 180000);
    const deadline = Date.now() + timeoutMs;
    let lastFailure = 'health endpoint has not become ready';
    while (Date.now() < deadline) {
      if (child.exitCode !== null || this.child !== child || this.processError) {
        throw new LocalTtsEngineError(this.processError || 'llama-server exited before becoming ready.');
      }
      try {
        const response = await fetch(new URL('/health', this.baseUrl), {
          method: 'GET',
          cache: 'no-store',
          signal: AbortSignal.timeout(1500),
        });
        if (response.ok) {
          const value = (await response.json()) as Record<string, unknown>;
          if (value.status === 'ok') return;
          lastFailure = 'health endpoint returned an unexpected status';
        } else {
          lastFailure = 'health endpoint returned HTTP ' + response.status;
        }
      } catch (error) {
        lastFailure = error instanceof Error ? error.message : String(error);
      }
      await delay(500);
    }
    throw new LocalTtsEngineError('Timed out waiting for the local TTS runtime: ' + lastFailure);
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
    if (child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
        resolve();
      }, 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
    if (this.child === child) this.child = undefined;
  }

  async onApplicationShutdown(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.logger.log('Stopping the Video Ware-managed llama-server process.');
    await this.stopChild(child);
  }
}