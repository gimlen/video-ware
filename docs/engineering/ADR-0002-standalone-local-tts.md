# ADR-0002: Make local TTS a native Video Ware subsystem

- **Status:** Accepted product direction; implementation in progress; owner-host acceptance pending.
- **Date:** 2026-12-29
- **Supersedes:** ADR-0001 (separate AutoActor HTTP runtime).
- **Scope:** `gimlen/video-ware` only.

## Context

The product requirement is a standalone Video Ware application. The user must not need a second custom application, checkout, server, API contract, runtime journal, API token, or separate project lifecycle to create narration.

The previous feature direction delegated the voice catalogue, reference validation, VoxCPM2 runtime invocation, durable request journal, replay and lock to AutoActor. That made AutoActor a product-level dependency. Copying its proprietary source into this AGPL-3.0-only repository is not acceptable.

## Decision

Implement narration as a first-party Video Ware subsystem. Video Ware owns the UI, workspace permissions and voice selection; `generate_speech` Task and BullMQ lifecycle; local runtime provisioning, health and process supervision; voice-direction presets and existing workspace audio reference selection; request identity, payload fingerprinting, durable journal, locking and crash recovery; WAV validation, normalization, provenance and SHA-256; Upload creation/finalization through the existing `StorageService`; and the existing Upload → `full_ingest` → Media pipeline and timeline/render path.

The inference engine is an implementation dependency, not a second user-managed application. The NestJS Worker launches and supervises a pinned `llama.cpp` inference process as its child. It binds to loopback only and is never exposed to the browser or network. A repository-owned PowerShell provisioner obtains/builds the pinned runtime and model into Video Ware's data root.

## Pinned engine and model

Engine:
- `llama.cpp v1.2.0`, commit `7b923e60af99239b876f33c192b736623ab573cf`.
- Runtime interface: `llama-server` TTS endpoint; Worker owns process lifecycle.
- Initial provisioning target: Windows x64 with Vulkan backend.
- License: MIT; the provisioner retains the upstream LICENSE notice.

Model package:
- `ggml-org/VoxCPM2-GGUF`, revision `7ea3060b0878d56dc14325b24daadd18de7a943c`.
- `VoxCPM2-BF16.gguf`, SHA-256 `64443012f0818a4397af4834d0203414103f97b2f8d3508f34a77f750d796eb8`.
- `mmproj-VoxCPM2-BF16.gguf`, SHA-256 `2d0be367461d11e12a8544487491936a8f1d61d70d5313bb25dd50a4693be2ee`.
- Apache-2.0 per the upstream GGUF repository metadata; preserve the attribution/license notice.

The versioned upstream TTS documentation lists VoxCPM2, voice design from a leading natural-language description and speaker-WAV cloning. The `llama-tts` CLI is explicitly a playground, not production-ready; the selected interface is the worker-supervised server process.

`scripts/provision-local-tts.ps1` has been added. It checks the Windows/CMake/Visual Studio/Vulkan prerequisites only when a runtime build is actually needed; repeat verification of an already-provisioned runtime and model set is local-only. Missing pinned llama.cpp source or model assets never trigger network access by default: the one-time bootstrap requires the explicit `-AllowNetworkBootstrap` switch. The script then verifies the exact llama.cpp commit and clean source state, builds only `llama-server` with Vulkan, writes a runtime manifest with the executable and every runtime-file SHA-256, downloads both model files and verifies their fixed SHA-256 values. The script is code-complete enough for owner execution but has not yet been run on the target workstation.

## Dependency and offline policy

- No AutoActor source dependency, process, HTTP client, endpoint, API token, request journal or separate repository is permitted in the target design.
- No remote TTS API, paid service or cloud fallback is added.
- Engine source, binaries, model weights, journal, artifacts and logs are managed under the local Video Ware data root and are not committed to application Git history.
- The provisioner obtains a pinned source/model package; after provisioning, the generation path must work with network access disabled.
- Do not use an unpinned nightly or silently download arbitrary model updates. Model/runtime hashes and version identity are checked before inference.

## Licensing

- Keep Video Ware's own code under its existing AGPL-3.0-only license.
- `llama.cpp` is MIT-licensed. Preserve its copyright/license notice with the locally provisioned runtime/source.
- The exact VoxCPM2 GGUF package is pinned to the upstream repository revision and SHA-256 values above; preserve the Apache-2.0 attribution notice.
- Do not copy proprietary AutoActor code, profile catalogues, voice-reference assets or its journal format. The Video Ware presets and journal are original implementations.

## Reliability and security requirements

- Use the stable Video Ware Task ID as the local synthesis idempotency key.
- Persist a normalized payload fingerprint and engine/model identity before starting inference.
- Reuse a verified completed WAV for an identical Task ID; never launch another synthesis merely because an earlier caller timed out.
- Treat a crash after inference begins but before a verified result is journaled as requiring reconciliation. Do not blindly regenerate. Represent unknown outcome separately from queue retryability: stop BullMQ resynthesis, preserve the queued Upload for same-Task reconciliation, and fail only confirmed permanent errors.
- Permit only one Worker process per `LOCAL_TTS_DATA_DIR`. `journal/.runtime.lock` is held for the managed `llama-server` lifetime and prevents a second Worker from binding another runtime to the same port.
- Serialize inference with a separate `journal/.synthesis.lock`. Both locks use exclusive file creation (`open('wx')`), not OS advisory locks. They remain after a process crash; stale locks fail closed and require explicit inspection/recovery. The runtime lock is released only after the child process exits; if process termination cannot be confirmed, retain the lock.
- Spawn the process without a shell; validate all paths and arguments; require the child log to confirm its exact loopback bind before checking `/health` and `/props.model_path`; bound runtime, output size and stderr; kill the process on timeout/cancellation where supported.
- Bind the engine to loopback only. No public listener, browser connection or remote API token.
- Validate RIFF/WAVE structure and actual sample metadata. The current adapter expects PCM16 mono 48 kHz; confirm this with real VoxCPM2 output before marking live acceptance.
- Never downgrade Uploads already in `PROCESSING`, `UPLOADED` or `READY` when synthesis errors occur. A permanent confirmed request failure may fail a still-queued Upload; unknown journal/transport/artifact outcomes preserve it for reconciliation.
- Preserve workspace authorization for reference Media and Upload records. The browser sends only a Media ID; the Worker resolves the authoritative Media/Upload pair, rejects non-canonical POSIX storage keys including Windows backslashes/nested paths, validates format, size and duration, hashes the bytes, and includes the reference Media ID/SHA-256 in the synthesis fingerprint and journal. S3 reads use a unique temporary directory for each reference read.
- Generated narration must continue through the existing Upload → `full_ingest` → Media pipeline. The Upload hook remains authoritative; the narration orchestrator adds an idempotent `ensureFullIngestTask` fallback for hook task-creation failures. Do not create Media directly, a parallel media catalogue or timeline.

## Consequences

Positive: one application repository and one product lifecycle; no AutoActor checkout, service process, API token or runtime network dependency; Video Ware owns voice presets, journaling, retries and output storage; existing Task, Upload, Media and timeline remain authoritative.

Trade-offs: initial provisioning requires Git, CMake, Visual Studio 2022 C++ tools, Vulkan SDK and network access to obtain the pinned assets; the model package is about 5 GB on disk; GPU memory, build compatibility, VoxCPM2 quality and runtime performance need owner-workstation validation; the current UI selects existing same-workspace WAV/MP3/FLAC Audio Media as a speaker reference; uploading a new reference directly from the narration dialog is not provided.

## Acceptance gates

1. No source or runtime code path requires AutoActor or `autoactor.tts.v1`.
2. Repeat local-TTS provisioning is offline by default; external source/model bootstrap requires the explicit `-AllowNetworkBootstrap` flag.
3. Video Ware identifies missing/incompatible runtime/model assets without contacting another project.
4. The provisioning script builds the pinned Vulkan runtime, verifies executable/model hashes and records license notices.
5. An operator can provision once, disable network access and still generate.
6. Worker owns inference process startup, readiness, bounded lifecycle and shutdown.
7. Video Ware voice-direction presets and existing workspace WAV/MP3/FLAC speaker references work; the worker rejects wrong-workspace, non-audio, unsupported or malformed references and binds reference Media ID/SHA-256 to the request journal.
8. Same-Task replay, changed-payload conflict, crash recovery, lock collision and unknown-outcome paths are tested.
9. The WAV becomes exactly one normal Upload, then exactly one Media record through the existing ingest pipeline.
10. The result can be used by the current timeline and FFmpeg render path.
11. Focused/full repository tests and live VoxCPM2/Vulkan acceptance are recorded on the owner workstation.

## References

- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/multimodal/tts.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/tools/server/README.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/build.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/LICENSE
- https://huggingface.co/ggml-org/VoxCPM2-GGUF/tree/7ea3060b0878d56dc14325b24daadd18de7a943c