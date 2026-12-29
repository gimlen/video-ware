# Standalone Local TTS — Video Ware Design

**Date:** 2026-12-29  
**Status:** Approved product direction; worker/runtime implementation in progress.

## Intent

Add local voiceover generation as a native Video Ware feature. The user interacts with one application and does not install, configure or launch AutoActor or another custom application. Generated narration becomes ordinary audio Media for the existing timeline.

## Goals

- Keep the complete product workflow in the canonical `gimlen/video-ware` repository.
- Use local inference only; no paid/cloud API and no upload of narration text or speaker references to third parties.
- Manage inference process, model assets, voice presets, request journal, locking and diagnostics from Video Ware.
- Reuse the stable PocketBase Task ID as the synthesis idempotency key.
- Preserve WAV validation, SHA-256, model/runtime revision and generation metadata.
- Store audio through the existing StorageService and Upload → `full_ingest` → Media path.
- Preserve the existing timeline and FFmpeg renderer as the single editing/export path.
- After initial provisioning, support offline generation.

## Product architecture

- Next.js UI: narration text, Video Ware-managed voice-direction preset, parameters, Task status and generated Media link.
- PocketBase: authoritative Task, Upload and Media records.
- BullMQ: stable speech job identity based on Task ID.
- NestJS Worker: validation, runtime process lifecycle, request journal, lock, synthesis call, WAV validation, storage and Upload finalization.
- Runtime manager: starts the pinned local llama.cpp process as a child bound to loopback. Worker owns readiness, timeout, cancellation, logs and process termination.
- Provisioner: repository-owned PowerShell script obtains pinned llama.cpp source and VoxCPM2 assets, compiles the Vulkan server, records a runtime manifest and verifies checksums under the Video Ware data root. The user does not maintain a second application/checkout.
- Existing Media library, timeline and FFmpeg render remain authoritative.

## Pinned engine

- `llama.cpp v1.2.0`, commit `7b923e60af99239b876f33c192b736623ab573cf`.
- Runtime target: `llama-server`, built for Windows x64 Vulkan.
- License: MIT.
- `llama-server` TTS endpoint `/tts` is an internal engine interface; it is never exposed outside loopback and is not directly called by the browser.
- The versioned upstream docs list VoxCPM2 voice design and cloning from speaker WAV. The generic `llama-tts` CLI is a playground, not the selected production-facing integration.

## Pinned VoxCPM2 assets

- Repository: `ggml-org/VoxCPM2-GGUF`, revision `7ea3060b0878d56dc14325b24daadd18de7a943c`.
- License: Apache-2.0 per upstream GGUF repository metadata.
- Main model: `VoxCPM2-BF16.gguf`; SHA-256 `64443012f0818a4397af4834d0203414103f97b2f8d3508f34a77f750d796eb8`.
- Matching mmproj: `mmproj-VoxCPM2-BF16.gguf`; SHA-256 `2d0be367461d11e12a8544487491936a8f1d61d70d5313bb25dd50a4693be2ee`.
- The provisioner verifies those exact hashes; model/runtime files are not committed to Git.

## Request and runtime lifecycle

1. Validate Task ownership, workspace and user.
2. Validate text length, preset ID, instruction, seed and VoxCPM2 parameters.
3. Resolve provisioned runtime/model readiness, including manifest and SHA-256 checks.
4. Fingerprint normalized text, voice preset, instruction, seed, generation parameters, engine commit and model revision.
5. Require a single Worker owner of the data root via `journal/.runtime.lock`, then acquire the per-synthesis exclusive-create lock `journal/.synthesis.lock`.
6. Inspect the durable journal: completed + matching fingerprint + verified artifact replays; changed inputs conflict; running/unknown/failed/corrupt/orphaned states fail closed; otherwise persist `running` before inference.
7. Run synthesis in the worker-owned engine process with bounded timeout and output size.
8. Validate RIFF/WAVE structure, channels, sample rate, bit depth, duration and size. Current adapter expectation is PCM16 mono 48 kHz and must be confirmed against real VoxCPM2 output.
9. Compute SHA-256, write artifact atomically and persist the completed journal entry.
10. Store through StorageService and finalize/reuse the deterministic Upload.
11. Let the existing Upload hook and `full_ingest` pipeline create/reuse Media.

A process crash after a `running` record or after synthesis starts must not cause another synthesis just because BullMQ retries. Manual reconciliation is required for unknown outcomes.

## Security and operations

- Engine listener is loopback-only; no remote bind, public route or browser-to-engine connection.
- Spawn process using an argument array, never a shell command string.
- Resolve executable/model paths from trusted configuration and verify the provisioned manifest and hashes.
- Bound child-process duration, stdout/stderr retention and output size.
- Reference audio access must be workspace-authorized when UI reference selection is implemented.
- Never put model text, reference audio or generated WAV in telemetry by default.
- Initial provisioning needs network access; the generation path must not use a network connection after provisioning.
- The current lock is a file created exclusively with `open('wx')`. It coordinates processes sharing the local data root but is not an OS advisory lock; abrupt crashes leave a stale lock that must be inspected manually.

## Current implementation boundaries

Present in the branch: task/queue adaptation, local runtime manager, VoxCPM2 request adapter, Video Ware-owned preset catalogue, local journal/lock, Upload orchestration, runtime/model pinning and Windows/Vulkan provisioner source. All repository tests are authored but not yet run on the owner workstation.

Not yet complete: user-selected speaker-reference upload/selection, real runtime provisioning on Windows, real GPU generation, offline acceptance, PocketBase Upload/full_ingest/Media acceptance, timeline preview, FFmpeg render and recovery tests on the owner host.

## Acceptance criteria

1. No source/runtime/config path requires AutoActor or `autoactor.tts.v1`.
2. Missing/incompatible runtime/model assets produce a clear diagnostic without calling an external service.
3. Provisioner builds the pinned Vulkan runtime, verifies hashes and stores notices.
4. After provisioning, generation succeeds with network disabled.
5. Worker owns process startup, readiness, bounded lifecycle and shutdown.
6. Video Ware voice presets work; speaker-reference selection is added with workspace authorization.
7. Same-Task replay returns the prior verified result; changed payload, in-progress or unknown outcome cannot trigger blind regeneration.
8. Locking, crash recovery, timeout, cancellation and WAV validation are tested.
9. One WAV creates exactly one ordinary Upload and one Media record through the existing ingest pipeline.
10. Media is usable on the existing timeline and renders through the existing FFmpeg path.
11. Focused/full checks and live VoxCPM2/Vulkan acceptance are recorded on the owner's workstation.

## References

- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/multimodal/tts.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/tools/server/README.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/build.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/LICENSE
- https://huggingface.co/ggml-org/VoxCPM2-GGUF/tree/7ea3060b0878d56dc14325b24daadd18de7a943c