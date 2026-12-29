# Local AutoActor TTS Integration Implementation Plan

> **For agentic workers:** Implement task-by-task in native mode. Steps use checkbox syntax for tracking.

**Goal:** Generate locally synthesized AutoActor narration as normal editable audio media in Video Ware.

**Architecture:** AutoActor exposes a versioned, loopback-first HTTP contract backed by its existing VoxCPM2 adapter. Video Ware submits a BullMQ speech job keyed by the PocketBase Task ID, validates the returned WAV, and stores it as a normal Audio Upload; existing ingest creates Media.

**Tech Stack:** Python 3.11+, VoxCPM2 CLI, HTTP/JSON + WAV, TypeScript, NestJS, BullMQ, PocketBase, Zod, Vitest.

**Spec:** docs/superpowers/specs/2026-12-29-autoactor-local-tts-design.md

## Global Constraints

- Video Ware's main and upstream make-ware/video-ware are not modified.
- AutoActor and Video Ware remain separate repositories; no AutoActor proprietary source is copied into Video Ware.
- AutoActor HTTP contract version is autoactor.tts.v1.
- AutoActor server remains loopback-only unless an operator explicitly configures a bearer token and allowed Host names.
- Synthesis is permitted only for an AutoActor VoiceProfile with audition status usable, an available WAV, and matching SHA-256.
- Returned audio must be PCM16 mono 48 kHz WAV, <=512 MiB, with matching hash and metadata.
- BullMQ job ID and AutoActor request ID are the Video Ware Task ID.
- Network timeout retries reuse the same request ID; an incomplete or failed AutoActor journal must not start a second synthesis automatically.
- The canonical project media, timeline and renderer remain Video Ware's.

## Review Focus

- AutoActor HTTP response is lost after a successful synthesis: the same Task ID must replay the verified artifact without a second VoxCPM2 invocation.
- AutoActor is busy with another synthesis: Video Ware must report the task failure/retry state without overwriting an artifact.
- Voice profile is pending, held, missing, or has a changed reference hash: no synthesis occurs.
- WAV headers or declared metadata are malformed/mismatched: Video Ware must reject the bytes before storing them.
- Worker restarts after WAV persistence but before task completion: retry must reuse the stable upload and AutoActor result, not create duplicate media.

---

### Task 1: AutoActor local HTTP contract

**Files:**
- Modify: src/autoactor/web/server.py
- Create: tests/test_tts_api.py
- Modify: README.md and create docs/LOCAL_TTS_API.md

**Interfaces:**
- GET /api/tts/health
- GET /api/tts/catalog
- POST /api/tts/synthesize accepts contract, request ID, text, voice profile ID, seed and optional generation parameters.
- Success is audio/wav with X-AutoActor-* provenance/hash/metadata headers.

- [ ] Keep default HTTP bind on loopback; reject non-loopback configuration without bearer auth and explicit Host allowlist.
- [ ] Test approved voice, denied voice, invalid request and unauthorized remote access.
- [ ] Test durable completed-result replay for the same request ID and no automatic rerun for incomplete/failed journals.
- [ ] Run python -m pytest -q and node --check src/autoactor/web/static/app.js.
- [ ] Document environment and HTTP contract.

### Task 2: Video Ware AutoActor client

**Files:**
- Create: worker/src/local-tts/autoactor-tts.client.ts
- Create: worker/src/local-tts/autoactor-tts.client.spec.ts
- Modify: worker/src/config/configuration.ts
- Modify: worker/src/config/validation.schema.ts

**Interfaces:**
- AutoActorTtsClient.health()
- AutoActorTtsClient.listProfiles()
- AutoActorTtsClient.synthesize(request)
- inspectPcm16Mono48kWav(buffer)

- [ ] Test RIFF/WAVE parsing for valid PCM16 mono 48 kHz, malformed chunks, stereo, wrong sample rate and empty data.
- [ ] Test HTTP status, contract/request-ID mismatch, oversized body and audio hash mismatch.
- [ ] Implement the client with bounded response streaming, timeout handling and no credential in URL.
- [ ] Test the client against the contract fixtures.

### Task 3: Speech task contract and BullMQ routing

**Files:**
- Modify: shared/src/enums.ts
- Modify: shared/src/types/metadata.ts
- Modify: shared/src/schema/task.ts
- Modify: shared/src/mutators/task.ts
- Modify: worker/src/queue/queue.constants.ts
- Modify: worker/src/queue/queue.module.ts
- Modify: worker/src/queue/queue.service.ts
- Test: worker/src/queue/queue.service.spec.ts

**Interfaces:**
- TaskType.GENERATE_SPEECH = 'generate_speech'
- GenerateSpeechPayload has text, voiceProfileId, seed, optional instruction and generation parameters.
- QueueService.addSpeechJob(task) submits a simple BullMQ job with jobId=task.id.

- [ ] Test that one speech task routes to the speech queue with stable job ID and payload.
- [ ] Implement the dedicated queue with default worker retry/backoff behavior.
- [ ] Include speech queue in queue metrics and Bull Board.
- [ ] Remove in-process speech orchestration from TaskEnqueuerService; speech tasks use the normal enqueue/claim flow.

### Task 4: Audio upload orchestration and worker processor

**Files:**
- Create: worker/src/local-tts/local-tts.module.ts
- Create: worker/src/local-tts/autoactor-speech.processor.ts
- Create: worker/src/tasks/audio-generation-orchestrator.service.ts
- Create tests for client/orchestrator/processor.
- Modify: worker/src/app.module.ts

**Interfaces:**
- Processor consumes { taskId, workspaceId, userId, input }.
- Orchestrator returns upload ID, deterministic storage path, WAV hash, duration, seed, voice profile and model/runtime provenance.

- [ ] Test deterministic Upload reuse by task ID after worker restart.
- [ ] Test that the generated WAV is stored via StorageService and finalized as UploadStatus.UPLOADED.
- [ ] Test that a timeout/409 does not choose a new request ID.
- [ ] Implement a BullMQ BaseSimpleProcessor with per-queue concurrency 1; task status changes come from the standard processor lifecycle.
- [ ] Verify ordinary .wav full-ingest creates Audio Media; do not create a second media pipeline.

### Task 5: Voice selection and narration creation UI

**Files:** determine after inspecting existing workspace/media/timeline UI patterns.

- [ ] Add an authenticated server-side proxy for AutoActor voice health/catalog; do not expose the bearer token to browser code.
- [ ] Add a UI control for text, approved voice profile, seed and optional instruction.
- [ ] Submit a GenerateSpeechPayload via the authenticated PocketBase task mutator.
- [ ] Display progress/failure and link the resulting Audio Media.
- [ ] Test UI validation, unavailable AutoActor and task submission.

### Task 6: Documentation and project working rules

**Files:**
- Modify: .env.example
- Create: docs/LOCAL_TTS_AUTOACTOR.md
- Create: AGENTS.md
- Create: docs/engineering/AI_DEVELOPMENT_RULES.md

- [ ] Document local setup, network topology for worker-to-AutoActor, token handling, retries and audio output.
- [ ] Adapt the owner's uploaded engineering playbook to Video Ware; preserve existing project guidance and avoid duplicate sources of truth.
- [ ] Add an ADR for the local service boundary and license isolation.

### Task 7: Verification and owner live acceptance

- [ ] Run AutoActor full Python suite.
- [ ] Run Video Ware shared build, worker typecheck/lint/tests and root yarn precommit.
- [ ] Review complete branch diff and security of all API/config paths.
- [ ] Run a real local VoxCPM2 synthesis on the owner's machine and verify Upload → Media(type=audio) → timeline preview/render.
- [ ] Report automated tests separately from live model acceptance; do not infer one from the other.
