# Video Ware — project profile

**Snapshot date:** 2026-12-29  
**Canonical repository:** `gimlen/video-ware`  
**Standalone local-TTS branch:** `feat/autoactor-local-tts`  
**Reference upstream:** `make-ware/video-ware` (read-only)

This profile distinguishes code that is present from behavior that has been verified on the owner's workstation. A source file or test file is not evidence that the associated feature has passed.

## Product and stack

Video Ware is a browser-based media editor with a Media library, multi-track timeline, background processing, and FFmpeg-based rendering. The local voiceover feature creates ordinary audio media for the existing timeline; it does not create another editor, media catalogue or render pipeline.

| Area | Observed implementation |
|---|---|
| Monorepo | Yarn 4.12.0 workspaces: `worker`, `webapp`, `shared`, `pb`, `cli` |
| Runtime | Node.js >=22 |
| Web app | Next.js 16, React 19 |
| Worker | NestJS 11, BullMQ 5 |
| Queue backend | Redis |
| Data/API | PocketBase |
| Shared contracts | `shared/`: Zod schemas, types, mutators and storage helpers |
| Storage | Existing local or S3 backends behind `StorageService` |
| Render | Existing timeline render tasks and FFmpeg pipeline |
| Tests | Vitest, happy-dom, Testing Library and jest-dom; no Playwright E2E project in this branch |
| Local TTS | Video Ware-owned worker/runtime/journal, using pinned llama.cpp + VoxCPM2 assets |

## Data ownership and media flow

- PocketBase `Tasks`, `Uploads` and `Media` remain the application-visible source of truth.
- BullMQ job identity for speech is the stable PocketBase Task ID.
- Upload bytes remain in the configured existing storage backend; do not introduce a separate voiceover storage tree.
- The existing Upload create/update hook is the normal producer of `full_ingest`. The narration orchestrator additionally calls `TaskMutator.ensureFullIngestTask` after finalizing its Upload, so a swallowed PocketBase hook task-creation error cannot leave a completed narration Upload without an ingest task. The helper reuses active/latest-successful tasks and replaces only failed/canceled/missing attempts; the existing ingest orchestrator remains the only owner of Media creation.
- The existing ingest orchestrator creates/reuses Media and fans out the existing processing tasks.
- Task Details resolves the returned narration `uploadId` to Media by UploadRef and checks workspace ownership.
- The existing multi-track timeline and FFmpeg render flow remain the only editing/export path.

## Standalone local voiceover path

1. Media page opens `GenerateVoiceoverDialog`.
2. Authenticated Next.js routes return the Video Ware-owned voice-direction presets and eligible audio references from the current workspace. They do not call another service or expose storage paths to the browser.
3. The webapp creates a PocketBase Task of type `generate_speech`.
4. The Worker routes the Task to BullMQ `SPEECH` and validates Task/workspace/user identity.
5. `LocalTtsEngineService` validates the selected voice direction and request, fingerprints the inputs plus any reference Media ID/SHA-256 and acquires the local exclusive-create lock.
6. `LocalTtsRuntimeService` validates the pinned runtime manifest and model SHA-256 values, starts or reuses the loopback-only `llama-server` process, requires the child log to confirm its exact successful loopback bind, checks `/health`, and verifies `/props.model_path` matches the model managed by this Worker.
7. The worker sends either a voice-design prompt or an existing same-workspace WAV/MP3/FLAC speaker reference as multipart `speaker_ref`. It validates RIFF/WAVE PCM16 mono 48 kHz and records the output SHA-256/provenance plus reference Media ID/SHA-256 in the local journal.
8. The orchestrator stores the WAV through `StorageService` and finalizes an ordinary Upload.
9. The existing Upload/full_ingest path creates/reuses normal audio Media.

## Pinned local runtime and assets

- Engine: `llama.cpp v1.2.0`, upstream commit `7b923e60af99239b876f33c192b736623ab573cf`.
- Backend: Windows x64 Vulkan for the initial provisioner.
- Model repository: `ggml-org/VoxCPM2-GGUF`, revision `7ea3060b0878d56dc14325b24daadd18de7a943c`, Apache-2.0 per repository metadata.
- Main model: `VoxCPM2-BF16.gguf`, SHA-256 `64443012f0818a4397af4834d0203414103f97b2f8d3508f34a77f750d796eb8`.
- Matching mmproj: `mmproj-VoxCPM2-BF16.gguf`, SHA-256 `2d0be367461d11e12a8544487491936a8f1d61d70d5313bb25dd50a4693be2ee`.
- `scripts/provision-local-tts.ps1` fetches the pinned source/model assets, builds the server with Vulkan, writes a runtime manifest and verifies both model hashes. It stores assets under Video Ware's configured data root, not in Git.
- The worker validates the executable hash from `runtime.manifest.json` and the fixed model/mmproj hashes before process startup.
- The build script has been authored but has not been run on the owner workstation. Windows/Vulkan compatibility, actual GPU use, memory use, audio format and output quality remain unverified.

The user does not maintain or launch a second app/service. Initial provisioning downloads a pinned source/model package and builds the runtime as part of Video Ware's setup. After provisioning, the generation path is intended to run offline.

## Reliability and security boundaries

- The worker launches the engine with an argument array and `shell: false`; the engine listener binds to `127.0.0.1` only.
- The stable Task ID is the local synthesis idempotency key. A deterministic fingerprint covers normalized text, voice preset, instruction, seed, parameters, engine revision and model revision.
- A `running` journal record is written before synthesis. A matching completed request replays only when the stored artifact SHA and WAV metadata still match.
- Changed payloads, corrupt journals, orphaned artifacts, missing completed artifacts and unknown/running outcomes fail closed; they must not trigger blind regeneration. `outcomeUnknown` is separate from queue retryability: BullMQ stops automatic resynthesis, while a still-queued Upload is preserved for same-Task reconciliation. Confirmed permanent errors fail only queued Uploads; processing/uploaded/ready records are never downgraded.
- Exactly one Worker process may own a `LOCAL_TTS_DATA_DIR`; `journal/.runtime.lock` is held for the managed `llama-server` lifetime.
- `journal/.synthesis.lock` serializes individual inference calls. Both use exclusive file creation, not OS advisory locks, and remain after an abrupt process death. Stale locks fail closed and require manual inspection before removal.
- A runtime lock is released only after the managed child process exits; if termination cannot be confirmed, the lock is retained to avoid launching another server on the same port.
- Use a local filesystem for journal and lock paths; arbitrary network filesystem semantics are not assumed.
- The UI has four Video Ware-owned voice-direction presets and can select an existing WAV/MP3/FLAC Audio Media record from the same workspace as a speaker reference. The worker independently checks Media/Upload workspace identity, Upload status/path, file signature, size, duration and SHA-256. Direct file upload from the narration dialog is not provided; add the audio to the workspace through the existing upload flow.
- The engine adapter currently requires PCM16 mono 48 kHz WAV. That output-format assumption is covered by tests as written but still needs a real VoxCPM2 run to verify.
- Word-level timing/alignment, captions, diarization and automatic timeline placement remain out of scope.

## Development and verification

From repository root:

```powershell
yarn install
yarn setup
.\scripts\verify-local-tts.ps1
.\scripts\verify-local-tts.ps1 -FullSuite
```

The verification script builds `@project/shared`, runs focused webapp/worker tests, runs TypeScript checks, checks formatting and parses both PowerShell scripts. It does not run provisioning, download model weights, start the live runtime or perform GPU synthesis.

Do not record tests as passed until the owner returns the output tied to the exact feature HEAD. Owner-local runtime and product acceptance remain separate: provisioning, real VoxCPM2 synthesis, offline generation, Upload/full_ingest/Media, timeline preview, FFmpeg render and same-Task replay.

## Unknown or deployment-specific

- Exact local `WORKER_DATA_DIR` / `LOCAL_TTS_DATA_DIR` and configured storage backend.
- Presence and versions of Git, CMake, Visual Studio 2022 C++ tools and Vulkan SDK on the owner's Windows machine.
- Whether the chosen BF16 model and Vulkan build fit the owner's GPU/system memory and produce the required WAV metadata.
- Runtime load time, generation speed, voice quality and failure/recovery behavior under real GPU execution.
- Full browser-to-export acceptance on the owner's live stack.