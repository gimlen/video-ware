import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GenerateSpeechPayloadSchema,
  StorageBackendType,
  UploadStatus,
  type GenerateSpeechPayload,
  type Upload,
} from '@project/shared';
import { AutoActorTtsClient } from '../local-tts/autoactor-tts.client';
import { PocketBaseService } from '../shared/services/pocketbase.service';
import { StorageService } from '../shared/services/storage.service';
import { generateStoragePath } from '@project/shared/storage';

@Injectable()
export class AudioGenerationOrchestratorService {
  private readonly logger = new Logger(AudioGenerationOrchestratorService.name);

  constructor(
    private readonly pocketbaseService: PocketBaseService,
    private readonly storageService: StorageService,
    private readonly autoActorTtsClient: AutoActorTtsClient,
    private readonly configService: ConfigService
  ) {}

  async generate(
    taskId: string,
    workspaceId: string,
    userId: string,
    input: GenerateSpeechPayload
  ): Promise<Record<string, unknown>> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) {
      throw new Error('Speech task ID is not a valid AutoActor request ID');
    }
    const payload = GenerateSpeechPayloadSchema.parse(input);
    if (!workspaceId || !userId) {
      throw new Error('generate_speech task is missing workspace or user context');
    }

    const fileName = `narration-${taskId}.wav`;
    const uploadFilter = this.pocketbaseService.getClient().filter(
      'WorkspaceRef = {:workspaceId} && name = {:fileName}',
      { workspaceId, fileName }
    );
    let upload = await this.pocketbaseService.uploadMutator.getFirstByFilter(
      uploadFilter
    );

    if (!upload) {
      upload = await this.pocketbaseService.uploadMutator.create({
        name: fileName,
        size: 0,
        status: UploadStatus.QUEUED,
        WorkspaceRef: workspaceId,
        UserRef: userId,
      });
    }

    const storagePath = generateStoragePath(workspaceId, upload.id, 'wav');
    if (upload.externalPath && upload.externalPath !== storagePath) {
      throw new Error(
        'Upload storage path does not match its deterministic task path'
      );
    }

    // The task ID is the idempotency key. On a network timeout, the worker
    // retries with this same ID; AutoActor replays a completed result or
    // refuses an unknown/incomplete attempt without synthesizing again.
    const synthesis = await this.autoActorTtsClient.synthesize({
      requestId: taskId,
      text: payload.text,
      voiceProfileId: payload.voiceProfileId,
      seed: payload.seed,
      ...(payload.instruction !== undefined
        ? { instruction: payload.instruction }
        : {}),
      ...(payload.generationParameters
        ? { generationParameters: payload.generationParameters }
        : {}),
    });

    if (synthesis.audio.length <= 0) {
      throw new Error('AutoActor returned an empty WAV artifact');
    }
    if (
      synthesis.requestId !== taskId ||
      synthesis.voiceProfileId !== payload.voiceProfileId ||
      !/^[0-9A-F]{64}$/.test(synthesis.audioSha256) ||
      !/^[0-9A-F]{64}$/.test(synthesis.referenceSha256)
    ) {
      throw new Error('AutoActor response provenance is incomplete or inconsistent');
    }

    const storageType = this.configService.get<StorageBackendType>(
      'storage.type',
      StorageBackendType.LOCAL
    );
    await this.storageService.upload(storagePath, synthesis.audio);

    const finalizedUpload: Upload =
      await this.pocketbaseService.uploadMutator.update(upload.id, {
        name: fileName,
        size: synthesis.audio.length,
        status: UploadStatus.UPLOADED,
        storageBackend: storageType,
        externalPath: storagePath,
        bytesUploaded: synthesis.audio.length,
        storageConfig: { type: storageType },
        errorMessage: '',
      });

    const result = {
      uploadId: finalizedUpload.id,
      fileName: finalizedUpload.name,
      storagePath,
      bytes: synthesis.audio.length,
      audioSha256: synthesis.audioSha256,
      durationSeconds: synthesis.durationSeconds,
      sampleRateHz: synthesis.sampleRateHz,
      channels: synthesis.channels,
      bitDepth: synthesis.bitDepth,
      voiceProfileId: synthesis.voiceProfileId,
      referenceSha256: synthesis.referenceSha256,
      seed: payload.seed,
      adapter: synthesis.adapter,
      adapterVersion: synthesis.adapterVersion,
      model: synthesis.model,
      modelRevision: synthesis.modelRevision,
      runtime: synthesis.runtime,
      runtimeRevision: synthesis.runtimeRevision,
      backend: synthesis.backend,
      elapsedSeconds: synthesis.elapsedSeconds,
      rtf: synthesis.rtf,
    };

    this.logger.log(
      `Generated narration Upload ${finalizedUpload.id} from task ${taskId} (${synthesis.durationSeconds.toFixed(2)}s, ${synthesis.audio.length} bytes)`
    );
    return result;
  }
}
