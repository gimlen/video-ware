# Standalone Local TTS — Video Ware Design

**Date:** 2026-12-29  
**Status:** Approved product direction; implementation pending.

## Intent

Add local voiceover generation as a native Video Ware feature. The user must interact with one application and must not have to install, configure or launch AutoActor or another custom application. Generated narration must become ordinary audio Media that can be placed, edited, mixed and rendered on Video Ware's existing timeline.

## Goals

- Keep the entire product workflow inside the canonical gimlen/video-ware repository and its existing application architecture.
- Use local inference only; no paid/cloud TTS API and no upload of narration text or speaker references to third parties.
- Manage the inference engine process, model assets, voice catalogue, request journal, locking and diagnostics from Video Ware.
- Reuse the stable PocketBase Task ID as the synthesis idempotency key.
- Preserve WAV validation, SHA-256, model/runtime revision and generation metadata.
- Store audio through the existing StorageService and Upload → full_ingest → Media path.
- Keep the existing timeline and FFmpeg renderer as the single editing/export path.
- After runtime/model provisioning, support offline generation.

## Non-goals

- Installing, configuring or running AutoActor separately.
- Copying or adapting proprietary AutoActor source or its journal implementation.
- A second timeline, task store, media catalogue or storage layout.
- Automatic montage generation or automatic timeline placement.
- Claiming word-level timing/captions without a verified alignment capability.
- Cloud fallback or any network dependency during the generation path.

## Product architecture

- Next.js UI: narration text, Video Ware-managed voice preset/reference selection, generation parameters, task status and generated Media navigation.
- PocketBase: authoritative Task, Upload and Media records.
- BullMQ: stable speech job identity based on Task ID.
- NestJS Worker: owns validation, runtime process lifecycle, request journal, lock, synthesis call, WAV validation, storage and Upload finalization.
- Runtime manager: starts the pinned local llama.cpp inference engine as a child process bound to loopback only. The worker owns readiness checks, timeout, cancellation, logs and process termination. The engine is an internal implementation detail, not a second user-managed application.
- Model/runtime assets: provisioned under Video Ware's configured data root, with pinned versions and SHA-256 checksums. Large binaries and model weights are excluded from Git.
- Existing Media library, timeline and FFmpeg render remain authoritative.

## Engine decision

Initial engine candidate: llama.cpp v1.2.0, pinned to commit 7b923e60af99239b876f33c192b736623ab573cf.

The versioned upstream TTS documentation lists VoxCPM2 support. VoxCPM2 supports voice design by a natural-language description at the beginning of the text and voice cloning from a speaker WAV (the reference is resampled to 16 kHz and truncated to the first 30 seconds). The server exposes /v1/audio/speech and /tts, with speaker_ref or speaker_ref_b64 support. This is a versioned upstream capability, not proof that the selected build or model already works on the owner workstation.

The generic llama-tts executable is described by upstream as a playground, not production-ready. Therefore Video Ware will supervise llama-server itself and use its TTS endpoint as an internal engine interface. The server must bind to loopback, use no public listener, and be started/stopped only by the Video Ware worker/runtime manager.

The engine source/build and model distribution must be pinned and reproducible. Do not use an unpinned nightly or silently download arbitrary model updates. Preserve the MIT license for llama.cpp and the exact model license/attribution for the chosen VoxCPM2 GGUF assets. Verify licenses and checksums when the first model package is selected.

## Request and runtime lifecycle

1. Validate Task ownership, workspace and user.
2. Validate text length, voice preset, reference ownership, reference format and generation parameters.
3. Resolve runtime and model readiness without starting synthesis.
4. Calculate a deterministic fingerprint from normalized request data, voice/reference hashes, engine version, model revision and generation parameters.
5. Acquire the per-runtime synthesis lock.
6. Inspect the durable journal:
   - completed + matching fingerprint + verified artifact: replay the same WAV;
   - existing ID with a different fingerprint: permanent conflict;
   - in-progress/unknown: stop and require reconciliation; never blindly synthesize again;
   - no prior entry: persist a preparing/running record before starting inference.
7. Run synthesis in the worker-owned engine process with bounded timeout and output size.
8. Validate RIFF/WAVE structure, channels, sample rate, sample format, duration and size; normalize only through an explicit, tested conversion step.
9. Compute SHA-256, persist the completed journal entry and artifact identity atomically.
10. Store through StorageService and finalize/reuse the deterministic Upload.
11. Let the existing Upload hook and full-ingest pipeline create/reuse Media.

A process crash at any point must not cause a second synthesis just because a queue retry occurs. Unknown outcomes need journal reconciliation.

## Security and operations

- Engine listener is loopback-only; no remote bind, public route or browser-to-engine connection.
- Spawn process using an argument array, never a shell command string.
- Resolve executable/model/reference paths from trusted configuration and authorized records; prevent traversal and symlink escapes where applicable.
- Bound child-process duration, stdout/stderr retention, memory/output size and concurrent tasks.
- Terminate process trees on timeout/shutdown/cancellation where supported; record an explicit terminal/reconciliation state.
- Reference audio is workspace-authorized; its bytes/hash are recorded with provenance, not copied into public web assets.
- Never put model text, reference audio or generated WAV in telemetry by default.
- Installation/import may need an initial deliberate download or offline package. Generation itself must not use a network connection.

## Retained work from the previous integration branch

The feature branch contains reusable product-level implementation: GenerateSpeech task schema, BullMQ SPEECH queue, task lifecycle, Upload orchestration, StorageService integration, Media/Task UI and tests. These pieces are not yet accepted as standalone because some depend on AutoActor config/client/catalogue routes and old AutoActor retry semantics.

Retain and adapt the provider-neutral Task/UI/Upload pieces. Replace the AutoActor HTTP client, voice catalogue proxy and bearer token configuration, AutoActor health/synthesize API assumptions, and AutoActor-specific journal/lock assumptions.

## Acceptance criteria

1. No source/runtime/config path requires AutoActor or autoactor.tts.v1.
2. Video Ware reports missing/incompatible engine/model assets clearly without contacting an external service.
3. Operator can provision/import a pinned runtime and model into Video Ware's own data root.
4. Once provisioned, the machine can generate a voiceover with network disabled.
5. Worker owns inference process startup, readiness, bounded lifecycle and shutdown.
6. Voice design prompts and workspace-authorized WAV references work with the pinned VoxCPM2 build.
7. Same-Task replay returns the prior verified result; changed payload, in-progress or unknown outcome cannot trigger blind regeneration.
8. Locking, crash recovery, timeout, cancellation and output validation are tested.
9. One generated WAV creates exactly one ordinary Upload and one Media record through the existing ingest pipeline.
10. Media is usable on the existing timeline and renders through the existing FFmpeg path.
11. Focused/full repository tests pass on the owner workstation; live VoxCPM2/Vulkan acceptance is recorded separately.

## References

- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/multimodal/tts.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/tools/server/README.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/build.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/LICENSE