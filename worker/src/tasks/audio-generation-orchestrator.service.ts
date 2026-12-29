import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GenerateSpeechPayloadSchema,
  StorageBackendType,
  UploadStatus,
  type GenerateSpeechPayload,
  type Upload,
} from '@project/shared';
import { LocalTtsEngineService } from '../local-tts/local-tts.engine';
import { LocalTtsEngineError } from '../local-tts/local-tts.errors';
import { PocketBaseService } from '../shared/services/pocketbase.service';
import { StorageService } from '../shared/services/storage.service';
import { generateStoragePath } from '@project/shared/storage';

@Injectable()
export class AudioGenerationOrchestratorService {
  private readonly logger = new Logger(AudioGenerationOrchestratorService.name);

  constructor(
    private readonly pocketbaseService: PocketBaseService,
    private readonly storageService: StorageService,
    private readonly localTtsEngine: LocalTtsEngineService,
    private readonly configService: ConfigService
  ) {}

  async generate(
    taskId: string,
    workspaceId: string,
    userId: string,
    input: GenerateSpeechPayload
  ): Promise<Record<string, unknown>> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) {
      throw new LocalTtsEngineError('Speech task ID is invalid.');
    }
    const payload = GenerateSpeechPayloadSchema.parse(input);
    if (!workspaceId || !userId) {
      throw new LocalTtsEngineError('generate_speech task is missing workspace or user context');
    }

    const fileName = `narration-${taskId}.wav`;
    const uploadFilter = this.pocketbaseService.getClient().filter(
      'WorkspaceRef = {:workspaceId} && UserRef = {:userId} && name = {:fileName}',
      { workspaceId, userId, fileName }
    );
    let upload = await this.pocketbaseService.uploadMutator.getFirstByFilter(uploadFilter);
    if (!upload) {
      upload = await this.pocketbaseService.uploadMutator.create({
        name: fileName,
        size: 0,
        status: UploadStatus.QUEUED,
        WorkspaceRef: workspaceId,
        UserRef: userId,
      });
    }

    const failQueuedUpload = async (reason: string): Promise<void> => {
      // Preserve an already-uploaded record; it may already be visible to the
      // normal ingest pipeline from a previous successful storage write.
      if (upload.status === UploadStatus.UPLOADED || upload.status === UploadStatus.READY) return;
      try {
        await this.pocketbaseService.uploadMutator.update(upload.id, {
          status: UploadStatus.FAILED,
          errorMessage: reason.slice(0, 2_000),
        });
      } catch (updateError) {
        this.logger.error(
          `Could not mark failed narration Upload ${upload.id}: ${updateError instanceof Error ? updateError.message : String(updateError)}`
        );
      }
    };

    const storagePath = generateStoragePath(workspaceId, upload.id, 'wav');
    if (upload.externalPath && upload.externalPath !== storagePath) {
      const error = new LocalTtsEngineError('Upload storage path does not match its deterministic task path');
      await failQueuedUpload(error.message);
      throw error;
    }

    // Task ID is the local synthesis idempotency key. A completed WAV is
    // replayed from the Video Ware journal; an unknown outcome is not
    // regenerated automatically under the same or a new ID.
    let synthesis: Awaited<ReturnType<LocalTtsEngineService['synthesize']>>;
    try {
      synthesis = await this.localTtsEngine.synthesize(taskId, payload);
      if (synthesis.audio.length <= 0) {
        throw new LocalTtsEngineError('The local TTS engine returned an empty WAV artifact.');
      }
      if (
        synthesis.taskId !== taskId ||
        synthesis.voiceProfileId !== payload.voiceProfileId ||
        !/^[0-9A-F]{64}$/.test(synthesis.audioSha256)
      ) {
        throw new LocalTtsEngineError('Local TTS response provenance is incomplete or inconsistent.');
      }
    } catch (error) {
      if (error instanceof LocalTtsEngineError && !error.retryable) {
        await failQueuedUpload(error.message);
      }
      throw error;
    }

    const storageType = this.configService.get<StorageBackendType>(
      'storage.type',
      StorageBackendType.LOCAL
    );
    await this.storageService.upload(storagePath, synthesis.audio);

    // Replaying the same Task after the ingest pipeline has advanced this
    // Upload must not move it backwards to UPLOADED.
    const finalUploadStatus =
      upload.status === UploadStatus.PROCESSING || upload.status === UploadStatus.READY
        ? upload.status
        : UploadStatus.UPLOADED;

    const finalizedUpload: Upload = await this.pocketbaseService.uploadMutator.update(upload.id, {
      name: fileName,
      size: synthesis.audio.length,
      status: finalUploadStatus,
      storageBackend: storageType,
      externalPath: storagePath,
      bytesUploaded: synthesis.audio.length,
      storageConfig: { type: storageType },
      errorMessage: '',
    });

    // PocketBase's upload hook is the normal producer of full_ingest, but it
    // logs and swallows task-create errors. It also intentionally does not
    // retrigger once an Upload is already uploaded. Ensure the canonical
    // ingest task exists after the Upload update so a successful WAV cannot
    // become an orphaned Upload with no Media pipeline.
    const ingest = await this.pocketbaseService.taskMutator.ensureFullIngestTask(
      workspaceId,
      userId,
      finalizedUpload.id
    );
    if (ingest.created) {
      this.logger.log(
        `Created fallback full_ingest task ${ingest.task.id} for narration Upload ${finalizedUpload.id}`
      );
    } else {
      this.logger.debug(
        `Reused full_ingest task ${ingest.task.id} for narration Upload ${finalizedUpload.id}`
      );
    }
    const result = {
      uploadId: finalizedUpload.id,
      fullIngestTaskId: ingest.task.id,
      fullIngestTaskCreated: ingest.created,
      fileName: finalizedUpload.name,
      storagePath,
      bytes: synthesis.audio.length,
      audioSha256: synthesis.audioSha256,
      durationSeconds: synthesis.durationSeconds,
      sampleRateHz: synthesis.sampleRateHz,
      channels: synthesis.channels,
      bitDepth: synthesis.bitDepth,
      voiceProfileId: synthesis.voiceProfileId,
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