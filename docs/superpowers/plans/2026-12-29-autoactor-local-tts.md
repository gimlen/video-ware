# Standalone Local TTS — implementation and verification plan

**Snapshot date:** 2026-12-29  
**Canonical repository:** gimlen/video-ware  
**Branch:** feat/autoactor-local-tts  
**Status:** Architecture pivot committed in documentation; standalone implementation not yet started.

> Code existing on this branch was built for the superseded AutoActor HTTP architecture. Do not count it as a completed standalone MVP gate until the AutoActor dependency has been removed and the replacement is verified.

## Goal

Generate locally synthesized narration as normal editable audio media using a TTS engine fully managed by Video Ware. Users must not need a separate AutoActor application, service, repository, runtime configuration or API token.

## Immutable constraints

- Keep main and make-ware/video-ware untouched. Continue on feat/autoactor-local-tts.
- Do not copy proprietary AutoActor source or assets into Video Ware.
- No paid/cloud TTS, no remote fallback and no network request during synthesis.
- No user-managed second app: the Worker owns the local inference process lifecycle.
- No second task store, media catalogue, storage layout or timeline.
- Use PocketBase Task ID as the stable idempotency key.
- Never blindly synthesize again after unknown outcome or interrupted journal.
- Model weights and generated runtime binaries are not committed to Git.
- Never merge PR #1 without explicit owner approval.

## Implementation workstreams

| # | Workstream | Required result | Status |
|---|---|---|---|
| 1 | Engine pinning and provisioning | Versioned llama.cpp build/runtime package, license notices, executable/model checksums, local data-root layout, offline import path | NOT STARTED |
| 2 | Runtime process manager | Worker-owned startup, loopback-only listener, health/readiness, process exit handling, timeout, cancellation and shutdown | NOT STARTED |
| 3 | Video Ware TTS gateway | Internal typed service for VoxCPM2 TTS, voice design, speaker WAV reference and validated engine parameters; no AutoActor API | NOT STARTED |
| 4 | Voice/profile ownership | Video Ware-owned preset catalogue, workspace-authorized reference records, validation and UI selection | NOT STARTED |
| 5 | Idempotency and recovery | Durable journal, deterministic fingerprint, per-runtime lock, completed replay, unknown outcome reconciliation and no blind retry | NOT STARTED |
| 6 | Product pipeline | Adapt existing GenerateSpeech task, UI, Upload orchestration and Task Details; preserve Upload → full_ingest → Media → Timeline | PARTIALLY REUSABLE; NOT ACCEPTED |
| 7 | Verification and live acceptance | Focused/full tests, offline generation, live VoxCPM2/Vulkan, Media/timeline/render and replay acceptance | NOT STARTED |

MVP counter: **0/7 accepted**. Workstream 6 has reusable code from the old implementation, but it remains unaccepted until its external-runtime dependencies are replaced.

## Research and pin

Candidate: llama.cpp v1.2.0, upstream commit 7b923e60af99239b876f33c192b736623ab573cf.

Verified from upstream versioned documentation:
- VoxCPM2 is listed as supported by TTS.
- Voice design uses a natural-language voice description at the start of the prompt.
- Voice cloning uses a speaker audio reference; VoxCPM2 reference handling is documented as resampled to 16 kHz and truncated to 30 seconds.
- llama-server supports /v1/audio/speech and /tts; reference bytes can be sent via multipart speaker_ref or speaker_ref_b64.
- llama-tts is explicitly described by upstream as a playground rather than production-ready.

Still unknown until owner-host validation:
- Which build configuration compiles and runs reliably on the target Windows/Vulkan system.
- Whether the chosen VoxCPM2 GGUF and mmproj produce correct WAV output on the owner's RX 5700 XT.
- Runtime memory, model load time, generation speed and output quality.
- Exact redistributed model license files/attribution and checksums for the selected artifacts.

## Verification levels

1. Repository checks: focused Vitest, TypeScript, lint/format/build and full test suites. Owner runs on Windows; do not claim passed without returned output tied to exact HEAD.
2. Runtime checks: managed child process starts, readiness is reported, process exit/timeouts and graceful shutdown work.
3. Offline checks: after provisioning, disable network and generate successfully.
4. Model checks: a real VoxCPM2 request using voice design and speaker reference; verify sample rate, channels, duration, waveform and SHA-256.
5. Product checks: Task → Upload → full_ingest → Media, then timeline placement, preview and FFmpeg render.
6. Reliability checks: same-ID completed replay; mismatched payload conflict; crash/unknown recovery; concurrent task lock; cancellation and stale lock behavior.

## Rules for completion

- A source file or test file existing is not evidence that it passed.
- A fake runtime adapter test is not a real GPU synthesis acceptance.
- A completed Task is not proof that the WAV is visible as Media.
- A valid WAV is not proof that timeline preview and FFmpeg export work.
- Record exact branch, HEAD, command, exit code and relevant output for each owner-run gate.
- No merge, deployment, destructive cleanup, paid service or change to main without explicit owner approval.

## Current branch transition

1. Remove AutoActor-only configuration, HTTP client, API proxy route and documentation.
2. Retain reusable provider-neutral Task, queue, Upload, Media and UI work.
3. Introduce a typed engine adapter and runtime manager around the pinned llama.cpp build.
4. Introduce the Video Ware-owned journal and lock.
5. Add tests for missing model/runtime, failed startup, timeouts, child exit, lock collision, idempotency conflicts and completed replay.

The former AutoActor design is preserved as historical context in ADR-0001. Current product architecture is ADR-0002.