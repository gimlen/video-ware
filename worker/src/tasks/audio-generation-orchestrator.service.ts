import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GenerateSpeechPayloadSchema,
  StorageBackendType,
  TaskStatus,
  UploadStatus,
  type Task,
  type Upload,
} from '@project/shared';
import { AutoActorTtsClient } from '../local-tts/autoactor-tts.client';
import { PocketBaseService } from '../shared/services/pocketbase.service';
import { StorageService } from '../shared/services/storage.service';

@Injectable()
export class AudioGenerationOrchestratorService {
  private readonly logger = new Logger(AudioGenerationOrchestratorService.name);

  constructor(
    private readonly pocketbaseService: PocketBaseService,
    private readonly storageService: StorageService,
    private readonly autoActorTtsClient: AutoActorTtsClient,
    private readonly configService: ConfigService
  ) {}

  async orchestrate(task: Task): Promise<void> {
    let upload: Upload | null = null;
    try {
      await this.pocketbaseService.taskMutator.update(task.id, {
        status: TaskStatus.RUNNING,
        progress: 5,
      });

      const payload = GenerateSpeechPayloadSchema.parse(task.payload ?? {});
      const workspaceRef = task.WorkspaceRef;
      const userRef = task.UserRef;
      if (!workspaceRef || !userRef) {
        throw new Error('generate_speech task is missing WorkspaceRef or UserRef');
      }

      // Stable upload name + task ID make orchestration replayable after a
      // worker restart. AutoActor uses the same task ID as its durable
      // idempotency key and returns a previously verified WAV instead of
      // synthesizing again.
      const fileName = `narration-${task.id}.wav`;
      upload = await this.pocketbaseService.uploadMutator.getFirstByFilter(
        `WorkspaceRef = "${workspaceRef}" && name = "${fileName}"`
      );

      if (upload?.externalPath && upload.bytesUploaded === upload.size && upload.size > 0) {
        await this.markSucceeded(task, upload, {
          audioSha256: undefined,
          durationSeconds: undefined,
          voiceProfileId: payload.voiceProfileId,
          seed: payload.seed,
          reusedExistingUpload: true,
        });
        return;
      }

      if (!upload) {
        upload = await this.pocketbaseService.uploadMutator.create({
          name: fileName,
          size: 0,
          status: UploadStatus.QUEUED,
          WorkspaceRef: workspaceRef,
          UserRef: userRef,
        });
      }

      await this.pocketbaseService.taskMutator.update(task.id, {
        progress: 15,
        result: {
          uploadId: upload.id,
          autoActorRequestId: task.id,
          fileName,
        },
      });

      const synthesis = await this.autoActorTtsClient.synthesize({
        requestId: task.id,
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

      const storagePath =
        upload.externalPath ||
        `uploads/${workspaceRef}/${upload.id}/original.wav`;
      await this.pocketbaseService.taskMutator.update(task.id, {
        progress: 75,
      });
      await this.storageService.upload(storagePath, synthesis.audio);

      const storageType = this.configService.get<string>(
        'storage.type',
        StorageBackendType.LOCAL
      ) as StorageBackendType;
      const finalizedUpload = await this.pocketbaseService.uploadMutator.update(
        upload.id,
        {
          name: fileName,
          size: synthesis.audio.length,
          status: UploadStatus.UPLOADED,
          storageBackend: storageType,
          externalPath: storagePath,
          bytesUploaded: synthesis.audio.length,
          storageConfig: { type: storageType },
          errorMessage: '',
        }
      );

      await this.markSucceeded(task, finalizedUpload, {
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
        reusedExistingUpload: false,
      });
      this.logger.log(
        `Generated narration Upload ${finalizedUpload.id} from task ${task.id} (${synthesis.durationSeconds.toFixed(2)}s, ${synthesis.audio.length} bytes)`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Speech generation task ${task.id} failed: ${message}`,
        error instanceof Error ? error.stack : undefined
      );
      try {
        await this.pocketbaseService.taskMutator.markFailed(task.id, message);
      } catch (markError) {
        this.logger.error(
          `Could not mark speech generation task ${task.id} as failed: ${markError instanceof Error ? markError.message : String(markError)}`
        );
      }
    }
  }

  private async markSucceeded(
    task: Task,
    upload: Upload,
    provenance: Record<string, unknown>
  ): Promise<void> {
    await this.pocketbaseService.taskMutator.markSuccess(task.id, {
      uploadId: upload.id,
      fileName: upload.name,
      storagePath: upload.externalPath,
      bytes: upload.size,
      ...provenance,
    });
  }
}
