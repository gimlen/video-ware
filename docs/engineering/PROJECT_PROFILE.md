# Video Ware — project profile

**Snapshot date:** 2026-12-29  
**Canonical repository:** `gimlen/video-ware`  
**Integration branch:** `feat/autoactor-local-tts`  
**Reference upstream:** `make-ware/video-ware` (read-only)

This profile records the architecture observed in the repository. It is not a guarantee that every optional service is configured in a given local deployment.

## Product and scope

Video Ware is a browser-based media editor with a Media library, multi-track timeline, background processing, and FFmpeg-based rendering. The current AutoActor feature adds local voiceover generation as ordinary audio media. It does not replace the editor, create another timeline, automatically position narration clips, or provide word-level TTS alignment.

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
| Local TTS peer | Separate AutoActor service over HTTP; not vendored into this repository |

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

## Local AutoActor voiceover path

1. Media page UI opens `GenerateVoiceoverDialog`.
2. Voice options are requested through the authenticated Next.js route `/api-next/local-tts/voices`. The AutoActor bearer token remains on the server.
3. The webapp creates a PocketBase Task of type `generate_speech`.
4. The worker routes it to BullMQ `SPEECH`, with the Task ID as the stable job ID.
5. `AutoActorSpeechProcessor` verifies task identity and delegates to `AudioGenerationOrchestratorService`.
6. The orchestrator calls AutoActor with the same Task ID as `request_id`, validates the returned WAV/provenance, writes it through `StorageService`, and finalizes an Upload record.
7. The Upload transition triggers the existing `full_ingest` path. Media is created/reused using the existing ingest code.

AutoActor is an independent proprietary project. The boundary is HTTP contract `autoactor.tts.v1`; source code must not be copied into this AGPL-3.0-only repository.

## Key constraints and risks

- A retry must reuse the original Task ID/request ID. A changed ID could duplicate synthesis after an uncertain network outcome.
- AutoActor stores a durable request journal and completed WAV in its configured output directory. TTS HTTP API requests sharing the same output/journal directory use an OS-managed lock (`.autoactor-tts-api.lock`) held across journal inspection, synthesis/replay, and response preparation. Competing API requests receive an explicitly retryable `503`; `/api/tts/health` reports the shared runtime as busy.
- This lock coordinates cooperating TTS HTTP API instances that resolve to the same output directory. It does not yet coordinate legacy UI/project synthesis routes running in separate processes. Until those entry points share the lock, run one AutoActor server process per runtime. Keep the output directory on local storage and use the same configured path for all API instances.
- AutoActor returns a retryable `503` only for runtime-busy responses carrying `X-AutoActor-Retryable: true`. Permanent HTTP responses are not retried automatically by the speech processor. Transport failures with unknown outcomes remain retryable under the same ID.
- When AutoActor binds beyond loopback, it exposes only its authenticated TTS API routes; non-TTS UI/project routes are blocked. The service has no built-in TLS. Use only a trusted private network/VPN and firewall the port; never expose it directly to the public Internet.
- The worker timeout defaults to 1,000,000 ms; the VoxCPM2 CLI timeout defaults to 900 seconds. Runtime load and generation time vary by host/GPU.
- The current payload carries text/profile/seed/instruction/generation parameters. It does not carry alignment timestamps, diarization, subtitle output, or timeline placement.
- A queue task becoming successful and a WAV appearing in Media are separate lifecycle steps; verify the Upload hook and full-ingest result rather than treating synthesis completion alone as end-to-end success.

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
