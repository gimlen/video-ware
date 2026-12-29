# Video Ware — project profile

**Snapshot date:** 2026-12-29  
**Canonical repository:** `gimlen/video-ware`  
**Integration branch:** `feat/autoactor-local-tts`  
**Reference upstream:** `make-ware/video-ware` (read-only)

This profile records the architecture observed in the repository. It is not a guarantee that every optional service is configured in a given local deployment.

## Product and scope

Video Ware is a browser-based media editor with a Media library, multi-track timeline, background processing, and FFmpeg-based rendering. The standalone local-TTS feature adds voiceover generation as ordinary audio media using an inference engine managed by Video Ware. It does not replace the editor, create another timeline, automatically position narration clips, or provide word-level TTS alignment.

## Repository and stack

| Area | Observed implementation |
|---|---|
| Monorepo | Yarn 4.12.0 workspaces: `worker`, `webapp`, `shared`, `pb`, `cli` |
| Runtime | Node.js >=22 |
| Web app | Next.js 16, React 19 |
| Worker | NestJS 11, BullMQ 5 |
| Queue backend | Redis |
| Data/API | PocketBase, with tracked hooks under `pb/pb_hooks/` |
| Shared contracts | `shared/`: Zod schemas, types, mutators, storage helpers |
| Media storage | Existing local or S3 backends behind `StorageService` |
| Render | Existing timeline render tasks and FFmpeg pipeline |
| Web tests | Vitest with happy-dom, Testing Library and jest-dom; no Playwright configuration or E2E project is present in this branch |
| Local TTS engine | Pinned local llama.cpp runtime, supervised by the Video Ware Worker; no AutoActor service |

Exact runtime versions for PocketBase, Redis, and FFmpeg depend on the deployment and are not asserted here.

## Data ownership and processing path

- PocketBase `Tasks`, `Uploads`, and `Media` records are the application-visible state.
- BullMQ jobs are worker execution records. The speech queue job ID is the stable PocketBase Task ID.
- Upload file bytes live in the configured existing storage backend; `Uploads.externalPath` points to the object/path. Do not introduce a separate voiceover storage tree.
- The tracked `pb/pb_hooks/hook-uploads-create.pb.js` handles both Upload create and update events. A transition into `uploaded` creates a `full_ingest` task only when `externalPath` exists and `bytesUploaded >= size`.
- Narration Upload reuse is scoped by workspace, user, and deterministic task-derived name. Retrying the same task preserves an existing `PROCESSING` or `READY` status instead of moving a completed Upload backward.
- `IngestOrchestratorService` handles `full_ingest`: it idempotently creates/reuses Media and fans out the existing process-upload and label-detection tasks.
- The dialog follows the created task through the existing `useTaskDetails` PocketBase realtime hook and displays queued/running/success/failed/canceled stage information without inventing a generation percentage.
- Task Details resolves the returned narration `uploadId` to a Media record by `UploadRef`, checks workspace ownership, and exposes the generated audio Media route once the ordinary ingest path has created it.
- The workspace Tasks type filter includes `generate_speech` (`Generate Voice-over`).
- The timeline and FFmpeg render flow remain the existing source of truth for editing and export.

## Standalone local voiceover path

1. Media page UI opens GenerateVoiceoverDialog.
2. The UI loads Video Ware's own local voice catalogue/configuration API. No AutoActor URL or token is involved.
3. The webapp creates a PocketBase Task of type generate_speech.
4. The worker routes it to BullMQ SPEECH, with the Task ID as the stable job ID.
5. The worker validates the request against Video Ware-owned voice presets and workspace-authorized reference media.
6. A worker-owned runtime manager verifies the pinned local engine/model assets, starts or reuses the managed loopback-only inference process, and checks readiness.
7. The worker persists an idempotency journal entry before synthesis, submits the request to its managed engine process, validates the completed WAV and records SHA-256/provenance.
8. The orchestrator writes the WAV through the existing StorageService and finalizes an ordinary Upload.
9. The Upload transition triggers the existing full_ingest path. Media is created/reused through the existing ingest code.

The engine process is an internal implementation detail supervised by Video Ware. Users do not install or launch a second application. Model and binary assets are provisioned into Video Ware's configured data directories and are not committed to Git. After provisioning, the generation path must work without network access.
## Key constraints and risks

- A retry must reuse the original PocketBase Task ID as the local synthesis idempotency key. A changed ID could duplicate generation after an uncertain worker outcome.
- The worker journal must fingerprint normalized request inputs and record engine/model identity before launching synthesis. Replaying a completed entry must verify the stored WAV; an interrupted/unknown entry must be reconciled, not blindly regenerated.
- TTS execution must be serialized per runtime/model unless bounded concurrency is explicitly supported and tested. A stale/unknown lock must fail closed; recovery must be explicit and auditable.
- The managed engine process must bind only to loopback, be launched without a shell, have bounded logs/output/timeouts, and be terminated on shutdown/cancellation where supported.
- The pinned llama.cpp TTS server supports WAV output and speaker-reference input. VoxCPM2 supports a leading natural-language voice description and speaker WAV reference. Engine capabilities and accepted parameters must be verified against the pinned version, not inferred from other model backends.
- The selected engine and model files are third-party assets. Pin revisions and checksums, preserve license notices, and do not place weights or generated binaries in Git.
- A generated WAV must pass structural and audio-metadata validation before storage. Normalize to the Video Ware ingest contract rather than assuming every model emits the same channel count or sample rate.
- PocketBase Task completion and the appearance of an Audio Media record are separate lifecycle steps; verify the ordinary Upload hook and full-ingest result.
- Word-level alignment, captions, diarization and automatic timeline placement remain out of scope until separate evidence/contracts exist.
## Development commands

From repository root:

```bash
yarn install
yarn setup
yarn workspace @project/shared build
yarn workspace @project/worker typecheck
yarn workspace @project/worker test
yarn workspace @project/worker build
yarn typecheck
yarn test
```

`yarn precommit` runs the repository's broad precommit workflow, including formatting/linting and builds. Inspect its script before running; do not use mutating commands as read-only checks.

Webapp component tests use Vitest and Testing Library. There is no configured Playwright browser-test project in this branch; browser-level E2E remains a separate future verification gate. Owner-local checks are documented in [LOCAL_VERIFICATION.md](LOCAL_VERIFICATION.md) and run from `scripts/verify-local-tts.ps1` in each repository.

## Engineering playbook

The project selectively adopts the uploaded Universal AI Engineering Playbook snapshot. Its source hash, included workflows, deliberate exclusions, and maintenance policy are recorded in [PLAYBOOK_ADOPTION.md](PLAYBOOK_ADOPTION.md). The canonical detailed workflow is [AI_DEVELOPMENT_RULES.md](AI_DEVELOPMENT_RULES.md); it is not a second product architecture or a claim that repository skills auto-load.

## Unknown or deployment-specific

- Exact PocketBase/Redis/FFmpeg versions and whether the worker runs directly on Windows, WSL, or inside a container.
- The storage backend and path configuration in the owner deployment.
- The local AutoActor host address reachable from the worker process.
- Whether the owner workstation's real VoxCPM2 runtime and reference catalogue are currently available to this branch.
- Full browser-to-export acceptance on the owner's live stack.

These must be established from the target environment rather than inferred from repository source.
