import { Module } from '@nestjs/common';
import { QueueModule } from '../queue/queue.module';
import { SharedModule } from '../shared/shared.module';
import { AutoActorTtsClient } from './autoactor-tts.client';
import { AutoActorSpeechProcessor } from './autoactor-speech.processor';
import { AudioGenerationOrchestratorService } from '../tasks/audio-generation-orchestrator.service';

@Module({
  imports: [SharedModule, QueueModule],
  providers: [
    AutoActorTtsClient,
    AudioGenerationOrchestratorService,
    AutoActorSpeechProcessor,
  ],
  exports: [AutoActorTtsClient],
})
export class LocalTtsModule {}
