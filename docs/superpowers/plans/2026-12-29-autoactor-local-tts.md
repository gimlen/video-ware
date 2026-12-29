# Local AutoActor TTS Integration — implementation and verification plan

**Snapshot date:** 2026-12-29  
**Canonical repositories:** `gimlen/video-ware` and `gimlen/AutoActor`  
**Video Ware branch:** `feat/autoactor-local-tts`  
**AutoActor branch:** `feat/local-tts-http-api`  
**Status vocabulary:** `IMPLEMENTED` means code/docs are present; `TESTS AUTHORED — NOT RUN` means test files exist but no execution result is available; `LIVE ACCEPTANCE NOT RUN` means owner runtime behavior has not been verified.

> A checked implementation item is **not** a passed test. Do not mark a verification gate complete until the owner has run the local command and returned output tied to the exact commit SHA.

## Goal and architecture

Generate locally synthesized AutoActor narration as normal editable audio media in Video Ware.

AutoActor exposes the versioned `autoactor.tts.v1` HTTP contract backed by its VoxCPM2 CLI adapter. Video Ware creates a PocketBase Task, routes a BullMQ speech job using the Task ID as `jobId`, validates the returned WAV, and stores it as an ordinary Audio Upload. The existing Upload → `full_ingest` → Media pipeline remains authoritative. The existing timeline and FFmpeg renderer remain the only editing/export path.

## Global constraints

- Keep Video Ware `main`, upstream `make-ware/video-ware`, and AutoActor `main` unchanged.
- Keep the two repositories and their license boundaries separate. No AutoActor proprietary source is copied into Video Ware.
- AutoActor remains loopback-first. Non-loopback mode requires bearer auth and a Host allowlist; plain HTTP is permitted only on a trusted private network/VPN with firewall controls.
- Only a usable voice profile with an available and hash-verified reference WAV may synthesize.
- Output is PCM16 mono 48 kHz WAV, <=512 MiB, with verified SHA/provenance.
- PocketBase Task ID = BullMQ job ID = AutoActor request ID. Never change the ID after an unknown outcome.
- Same-output-directory TTS HTTP API requests are serialized with an OS-managed lock. Legacy AutoActor UI/project generation routes are not yet coordinated by that lock across processes; run one AutoActor server process per runtime until all generation entry points share it.
- Failed/incomplete journals require manual reconciliation; no blind re-synthesis.
- No second media catalog, storage layout, task store, or timeline. No word-level alignment, captions, diarization, automatic timeline placement, or automatic montage generation in this slice.

## Implementation status

| Workstream | Implementation status | Test / acceptance status |
|---|---|---|
| 1. AutoActor API | **IMPLEMENTED** — health/catalog/synthesize, validation, provenance, journal/replay, auth/Host rules, TTS API cross-process lock | **TESTS AUTHORED — NOT RUN**. Includes cross-process lock recovery, health busy state, and API 503 refusal while another process owns the lock |
| 2. Video Ware HTTP client | **IMPLEMENTED** — bounded streaming, WAV inspection, contract/ID/profile/hash/metadata checks, retry classification | **TESTS AUTHORED — NOT RUN** |
| 3. Task contract and speech queue | **IMPLEMENTED** — GenerateSpeech schema/mutator, SPEECH queue registration/metrics/board, stable task ID, standard worker lifecycle | **TESTS AUTHORED — NOT RUN** |
| 4. Worker orchestration and Upload | **IMPLEMENTED** — task identity checks, owner-scoped Upload reuse, deterministic storage path, WAV provenance, status preservation on retry | **TESTS AUTHORED — NOT RUN**. PocketBase hook/full-ingest live behavior not verified |
| 5. Voice UI | **IMPLEMENTED** — authenticated voice proxy, approved profile selector, text/seed/instruction input, busy-state handling, task submission, realtime task status/stage/failure, Task Details link and generated Media link after ingest | Unit tests plus Testing Library component tests for catalogue/busy/submit/status transitions and Task Details Media-event navigation are **AUTHORED — NOT RUN**; browser E2E remains open (no Playwright setup in this repo branch) |
| 6. Documentation and engineering rules | **IMPLEMENTED** — operations guide, ADR, adapted playbook, agent rules, project profile, manual evaluation fixtures, checkpoint/verification templates and five on-demand skills | Source paths checked through GitHub; instruction regression cases are not evaluated |
| 7. Verification / owner acceptance | **NOT COMPLETE** | Focused local Windows verification scripts are present in both feature branches; owner-run output and live workstation acceptance are still pending |

## 1. AutoActor local HTTP contract — IMPLEMENTED

**Key paths**
- `src/autoactor/web/server.py`
- `src/autoactor/adapters/voxcpm2_cli.py`
- `src/autoactor/infrastructure/runtime_file_lock.py`
- `tests/test_tts_api.py`
- `tests/test_runtime_file_lock.py`
- `docs/LOCAL_TTS_API.md`

**Implemented behavior**
- `GET /api/tts/health`, `GET /api/tts/catalog`, and `POST /api/tts/synthesize`.
- Strict request fields, stable safe request ID, body/text bounds, approved reference eligibility and reference hash validation.
- Completed request journal and audio artifact replay for identical inputs; failed/incomplete/mismatched attempts do not regenerate automatically.
- Default loopback bind; non-loopback listener requires bearer token and Host allowlist and only exposes authenticated TTS routes.
- Cross-process advisory lock in the configured output/journal directory. Busy callers get retryable 503 with Retry-After; health probes the same lock.
- Limitation: legacy UI/project generation entry points do not yet share the cross-process lock.

**Tests authored, not run**
- Valid WAV response/provenance.
- Same-ID completed replay without duplicate adapter call.
- Unapproved profile rejection.
- Token, Host allowlist, non-loopback route restrictions, loopback token policy and malformed Origin handling.
- Busy-runtime retryable response.
- Cross-process lock exclusion/recovery, health reports external lock, and synthesis rejected with 503 while another process owns the lock.

**Verification gate — OPEN:** run `scripts/verify-local-tts.ps1` in the AutoActor checkout. The broader `scripts/acceptance-windows.ps1` is available for the full Python/packaging acceptance. GPU/live synthesis is a separate owner acceptance gate.

## 2. Video Ware AutoActor HTTP client — IMPLEMENTED

**Key paths**
- `worker/src/local-tts/autoactor-tts.client.ts`
- `worker/src/local-tts/autoactor-tts.client.spec.ts`
- `worker/src/config/configuration.ts`
- `worker/src/config/validation.schema.ts`

**Implemented behavior**
- Reads enabled/base URL/token/timeout configuration.
- Refuses credential-bearing URLs and non-loopback destinations without a token.
- Health and usable voice catalogue clients.
- Bounded streaming of audio response (512 MiB maximum).
- Parses RIFF/WAVE chunks and validates PCM16 mono 48 kHz, output hash, response contract, request/profile IDs, reference SHA, and declared WAV metadata.
- Retries only unknown-outcome transport errors or an HTTP response explicitly marked retryable by AutoActor.

**Tests authored, not run**
- Valid WAV, stereo and truncated WAV rejection.
- Contract, request/profile ID, hash, and metadata mismatch.
- Same-ID timeout replay semantics.
- Explicit retryable-header classification vs permanent errors.

**Verification gate — OPEN:** run the Video Ware `scripts/verify-local-tts.ps1`; it runs the focused worker tests, worker typecheck and integration-file formatting checks.

## 3. Speech task contract and BullMQ routing — IMPLEMENTED

**Key areas**
- `shared/src/enums.ts`
- `shared/src/types/metadata.ts`
- `shared/src/schema/task.ts`
- `shared/src/mutators/task.ts`
- `worker/src/queue/`

**Implemented behavior**
- `TaskType.GENERATE_SPEECH` and strict `GenerateSpeechPayloadSchema`.
- Dedicated `SPEECH` queue included in registration, queue metrics, and Bull Board.
- Stable BullMQ `jobId = task.id`.
- Speech tasks use the normal queued/claimed/active/completed/failed lifecycle instead of an in-process special case.

**Tests authored, not run**
- Speech job routes to the expected queue and retains task ID across duplicate enqueue.
- Configuration validation for timeout and token policy.

**Verification gate — OPEN:** run the Video Ware local verification script; it builds `@project/shared`, runs the speech queue/config tests, and typechecks the worker.

## 4. Worker orchestration and Upload lifecycle — IMPLEMENTED

**Key paths**
- `worker/src/local-tts/autoactor-speech.processor.ts`
- `worker/src/local-tts/autoactor-speech.processor.spec.ts`
- `worker/src/local-tts/local-tts.module.ts`
- `worker/src/tasks/audio-generation-orchestrator.service.ts`
- `worker/src/tasks/audio-generation-orchestrator.service.spec.ts`
- `pb/pb_hooks/hook-uploads-create.pb.js`

**Implemented behavior**
- Processor verifies PocketBase task type, task ID, workspace and user identity.
- Orchestrator creates/reuses narration Upload under the same workspace and user, keyed by deterministic task-derived filename.
- WAV bytes are stored through the existing `StorageService` at the canonical storage path.
- Permanent request/profile errors mark an unfinished Upload failed; unknown transport outcomes preserve the queued Upload for a same-ID retry.
- Existing `PROCESSING`/`READY` Upload state is preserved if a task is replayed after ingest has advanced it.
- Upload completion data matches the existing completeness gate; normal PocketBase Upload hook is expected to create `full_ingest`, which is then processed by the existing ingest orchestrator.

**Tests authored, not run**
- Ordinary Upload and deterministic path.
- Existing Upload/task ID reuse after worker retry.
- Workspace/user-scoped lookup, wrong path refusal, timeout same-ID behavior.
- Permanent failure vs unknown transport failure.
- Preserve READY on replay; do not downgrade already-uploaded records.
- Processor permanent/retryable outcome handling.

**Verification gate — OPEN:** the Video Ware local verification script includes orchestrator and processor tests. Separately verify on a real PocketBase/worker/storage stack that one Upload transition creates one full-ingest task and one audio Media record.

## 5. Voice selection and narration creation UI — IMPLEMENTED

**Key paths**
- `webapp/src/app/api-next/local-tts/voices/route.ts`
- `webapp/src/components/media/generate-voiceover-dialog.tsx`
- `webapp/src/app/ws/[workspaceId]/media/page.tsx`

**Implemented**
- Authenticated server-side proxy for health and approved/available voice profiles; bearer token remains server-side.
- Media page action opens dialog for narration text, approved voice, seed and optional instruction.
- UI handles loading/unavailable/empty catalogue and runtime busy state.
- Dialog creates an authenticated `generate_speech` PocketBase Task, preserves its ID, and follows it through the existing `useTaskDetails` realtime hook. The persistent status panel shows queued/running/success/failed/canceled states, explains worker-waiting and VoxCPM2 synthesis stages, exposes task errors, and links to Task Details. It does not invent a generation percentage because the current AutoActor API does not expose one.
- Task Details subscribes to workspace Media after the speech task returns its Upload ID, resolves the Media record by UploadRef, and adds a direct link after normal ingest completes.
- The workspace Tasks type filter now includes `Generate Voice-over`.

**Remaining**
- Component coverage is authored in `webapp/src/components/media/generate-voiceover-dialog.test.tsx` and `webapp/src/components/task/task-details-generated-audio.test.tsx`. It covers catalogue auth/header handling, task payload submission, busy-state blocking, queued/running/success/failed/canceled messaging, the Task Details link, workspace/UploadRef filtering for Media events, and subscription cleanup.

**Verification gate — OPEN:** run the Video Ware local verification script for component tests, typecheck and formatting. The current branch has no Playwright configuration, script, or E2E project; do not introduce a second browser-test harness solely for this feature. Browser-level E2E and live-stack acceptance remain separate open gates. Do not add a parallel task-status store or polling layer.

## 6. Documentation and engineering rules — IMPLEMENTED

**Canonical documents**
- `AGENTS.md`
- `docs/engineering/AI_DEVELOPMENT_RULES.md`
- `docs/engineering/PROJECT_PROFILE.md`
- `docs/engineering/LOCAL_VERIFICATION.md`
- `docs/engineering/PLAYBOOK_ADOPTION.md`
- `docs/engineering/ADR-0001-local-autoactor-tts.md`
- `docs/LOCAL_TTS_AUTOACTOR.md`
- `docs/engineering/AGENT_EVALUATION.md`
- `docs/engineering/AGENT_CHECKPOINT_TEMPLATE.md`
- `docs/engineering/VERIFICATION_REPORT_TEMPLATE.md`
- `.agents/skills/README.md` and five on-demand skills.

The uploaded playbook was selectively adapted. The archive itself was not copied into the repository. Portable skills are explicit/manual-load procedures and are not assumed to auto-load in all clients.

**Documentation gate:** re-check links and current lock/retry statements during final review; run agent-behavior evaluation fixtures only when an appropriate trace/evaluator is available.

## 7. Local verification and owner live acceptance — NOT COMPLETE

**Owner-run Windows checks**
- AutoActor: `scripts/verify-local-tts.ps1` for the focused TTS API/lock suite, JavaScript syntax/module checks and PowerShell parser checks; `scripts/acceptance-windows.ps1` for the broader Python/packaging diagnostics.
- Video Ware: `scripts/verify-local-tts.ps1` for shared contract build, focused webapp/worker Vitest tests, typechecks and formatting checks. Pass `-FullSuite` to run full webapp and worker suites.
- The scripts do not start live VoxCPM2 synthesis. A script being present is not a test result; mark a gate only after the owner returns its output for the exact HEAD.

**Owner workstation / live stack**
1. Verify AutoActor health and approved voice catalogue from the worker-reachable address.
2. Run one real VoxCPM2 synthesis and verify output WAV/hash/provenance.
3. Verify Video Ware Task lifecycle and Upload completion.
4. Verify one full-ingest task and one Audio Media record.
5. Find the generated Media in the browser, place it on the existing timeline, preview, and render through FFmpeg.
6. Verify same-ID replay and no duplicate synthesis/Media after a simulated or observed unknown outcome.

**Never merge based on tests merely being present.** PR #1 remains draft until the owner-local checks pass on the exact feature HEADs, the live owner acceptance list is complete, residual risks are recorded, and the owner explicitly authorizes merge.
