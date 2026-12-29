import { Module } from '@nestjs/common';
import { QueueModule } from '../queue/queue.module';
import { SharedModule } from '../shared/shared.module';
import { LocalTtsRuntimeService } from './local-tts.runtime';
import { LocalTtsEngineService } from './local-tts.engine';
import { LocalTtsSpeechProcessor } from './local-tts-speech.processor';
import { AudioGenerationOrchestratorService } from '../tasks/audio-generation-orchestrator.service';

@Module({
  imports: [SharedModule, QueueModule],
  providers: [
    LocalTtsRuntimeService,
    LocalTtsEngineService,
    AudioGenerationOrchestratorService,
    LocalTtsSpeechProcessor,
  ],
  exports: [LocalTtsEngineService],
})
export class LocalTtsModule {}