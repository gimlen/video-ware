import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import {
  GenerateSpeechPayloadSchema,
  MediaType,
  StorageBackendType,
  UploadStatus,
  type GenerateSpeechPayload,
  type Upload,
} from '@project/shared';
import {
  LocalTtsEngineService,
  type LocalTtsSpeakerReference,
} from '../local-tts/local-tts.engine';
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

    // Resolve and validate a speaker reference before creating the output
    // Upload. The client supplies only a Media ID; no client-supplied path,
    // URL, MIME type or bytes are trusted by the worker.
    // Defer reading a reference until the engine has checked its journal.
    // A completed Task can replay its own WAV even if the source Media was later
    // removed; only a genuinely new synthesis needs the original audio bytes.
    const speakerReferenceProvider = payload.referenceMediaId
      ? () => this.resolveSpeakerReference(workspaceId, payload.referenceMediaId!)
      : undefined;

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
      synthesis = speakerReferenceProvider
        ? await this.localTtsEngine.synthesize(
            taskId,
            payload,
            speakerReferenceProvider
          )
        : await this.localTtsEngine.synthesize(taskId, payload);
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
      ...(synthesis.referenceMediaId
        ? { referenceMediaId: synthesis.referenceMediaId }
        : {}),
      ...(synthesis.referenceSha256
        ? { referenceSha256: synthesis.referenceSha256 }
        : {}),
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

  private async resolveSpeakerReference(
    workspaceId: string,
    mediaId: string
  ): Promise<LocalTtsSpeakerReference> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(mediaId)) {
      throw new LocalTtsEngineError('Speaker reference Media ID is invalid.');
    }

    const media = await this.pocketbaseService.mediaMutator.getById(mediaId, [
      'UploadRef',
    ]);
    if (
      !media ||
      media.WorkspaceRef !== workspaceId ||
      media.mediaType !== MediaType.AUDIO
    ) {
      throw new LocalTtsEngineError(
        'Speaker reference must be an audio Media record in the same workspace.'
      );
    }

    const upload = media.expand?.UploadRef;
    if (
      !upload ||
      upload.WorkspaceRef !== workspaceId ||
      !upload.externalPath ||
      ![
        UploadStatus.UPLOADED,
        UploadStatus.PROCESSING,
        UploadStatus.READY,
      ].includes(upload.status)
    ) {
      throw new LocalTtsEngineError(
        'Speaker reference audio is not backed by a completed workspace Upload.'
      );
    }

    if (
      !Number.isFinite(media.duration) ||
      media.duration <= 0 ||
      media.duration > 30
    ) {
      throw new LocalTtsEngineError(
        'Speaker reference audio must be longer than zero and no longer than 30 seconds.'
      );
    }

    const extension = path.extname(upload.externalPath).toLowerCase();
    const format = extension === '.wav'
      ? { mimeType: 'audio/wav' as const, fileName: 'speaker-reference.wav' }
      : extension === '.mp3'
        ? { mimeType: 'audio/mpeg' as const, fileName: 'speaker-reference.mp3' }
        : extension === '.flac'
          ? { mimeType: 'audio/flac' as const, fileName: 'speaker-reference.flac' }
          : undefined;
    if (!format) {
      throw new LocalTtsEngineError(
        'Speaker reference must be an uploaded WAV, MP3 or FLAC file.'
      );
    }

    const expectedPrefix = `uploads/${workspaceId}/${upload.id}/`;
    const storageSegments = upload.externalPath.split('/');
    const storageFileName = storageSegments[3] || '';
    // Storage keys are canonical POSIX-style keys. Backslashes are rejected
    // because Windows path normalization treats them as separators even
    // though String.split('/') does not. Keep the key to one filename under
    // this exact Upload directory; never resolve nested paths from a record.
    if (
      !upload.externalPath.startsWith(expectedPrefix) ||
      upload.externalPath.includes('\\') ||
      upload.externalPath.includes('\0') ||
      storageSegments.length !== 4 ||
      storageSegments[0] !== 'uploads' ||
      storageSegments[1] !== workspaceId ||
      storageSegments[2] !== upload.id ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(storageFileName) ||
      storageFileName === '.' ||
      storageFileName === '..'
    ) {
      throw new LocalTtsEngineError(
        'Speaker reference Upload path does not match its workspace and Upload identity.'
      );
    }

    const storageBackend =
      upload.storageBackend ??
      upload.storageConfig?.type ??
      this.configService.get<StorageBackendType>(
        'storage.type',
        StorageBackendType.LOCAL
      );
    // StorageService uses recordId to namespace S3 temp downloads. Give
    // this read its own directory so a concurrent ingest or another TTS Task
    // cannot share or delete the temporary reference while it is being read.
    const referenceTempRecordId = 'local-tts-reference-' + randomUUID();
    const localPath = await this.storageService.resolveFilePath({
      storagePath: upload.externalPath,
      storageBackend,
      recordId: referenceTempRecordId,
    });

    try {
      const fileStat = await stat(localPath);
      const maximumBytes = 32 * 1024 * 1024;
      if (!fileStat.isFile() || fileStat.size <= 0 || fileStat.size > maximumBytes) {
        throw new LocalTtsEngineError(
          'Speaker reference file must be a non-empty WAV/MP3/FLAC no larger than 32 MiB.'
        );
      }
      if (
        !Number.isSafeInteger(upload.size) ||
        upload.size <= 0 ||
        fileStat.size !== upload.size ||
        (typeof upload.bytesUploaded === 'number' &&
          upload.bytesUploaded !== upload.size)
      ) {
        throw new LocalTtsEngineError(
          'Speaker reference bytes do not match the finalized Upload size.'
        );
      }

      const audio = await readFile(localPath);
      const validWav =
        format.mimeType === 'audio/wav' &&
        audio.length >= 12 &&
        audio.toString('ascii', 0, 4) === 'RIFF' &&
        audio.toString('ascii', 8, 12) === 'WAVE';
      const validMp3 =
        format.mimeType === 'audio/mpeg' &&
        audio.length >= 4 &&
        ((audio.toString('ascii', 0, 3) === 'ID3') ||
          (audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0));
      const validFlac =
        format.mimeType === 'audio/flac' &&
        audio.length >= 4 &&
        audio.toString('ascii', 0, 4) === 'fLaC';
      if (!validWav && !validMp3 && !validFlac) {
        throw new LocalTtsEngineError(
          'Speaker reference bytes do not match the stored WAV/MP3/FLAC file extension.'
        );
      }

      return {
        mediaId: media.id,
        fileName: format.fileName,
        mimeType: format.mimeType,
        audio,
        sha256: createHash('sha256').update(audio).digest('hex').toUpperCase(),
        durationSeconds: media.duration,
      };
    } finally {
      // No-op for local storage; removes the worker temp copy after S3 reads.
      await this.storageService.cleanup(localPath);
    }
  }
}