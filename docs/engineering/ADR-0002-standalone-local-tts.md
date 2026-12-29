# ADR-0002: Make local TTS a native Video Ware subsystem

- **Status:** Accepted product direction; implementation pending.
- **Date:** 2026-12-29
- **Supersedes:** ADR-0001 (separate AutoActor HTTP runtime).
- **Scope:** gimlen/video-ware only.

## Context

The product requirement is a standalone Video Ware application. The user must not need a second custom application, checkout, server, API contract, runtime journal, API token, or separate project lifecycle to create narration.

The previous feature direction delegated essential behavior to AutoActor: voice catalogue and reference validation; VoxCPM2 runtime invocation; durable request journal and completed WAV replay; process-level locking and diagnostics. This is a product-level dependency, not merely an optional network integration.

Video Ware is AGPL-3.0-only. AutoActor is proprietary. AutoActor source must not be copied or adapted into Video Ware.

## Decision

Implement narration as a first-party Video Ware subsystem. Video Ware owns the UI, workspace permissions and voice selection; generate_speech Task and BullMQ lifecycle; local runtime discovery, provisioning, health and process supervision; voice-design presets and user-selected reference audio; request identity, payload fingerprinting, durable journal, locking and crash recovery; WAV validation, normalization, provenance and SHA-256; Upload creation/finalization through the existing StorageService; and the existing Upload to full_ingest to Media pipeline and timeline/render path.

The inference engine is an implementation dependency, not a second user-managed application. The NestJS Worker launches and supervises a pinned llama.cpp inference process as its child. It binds to loopback only and is never exposed to the browser or network. Video Ware owns the binary/model paths, compatibility checks, command construction, timeout/termination, output validation and diagnostics.

## Engine candidate and versioning

Initial engine candidate: llama.cpp v1.2.0, upstream commit 7b923e60af99239b876f33c192b736623ab573cf. The internal engine interface is the llama-server TTS endpoint, with process lifecycle owned by Worker.

The versioned upstream TTS documentation lists VoxCPM2. It documents voice design via a natural-language description at the start of the prompt and speaker cloning from a speaker WAV. The server supports TTS requests using the /v1/audio/speech and /tts endpoints. The generic llama-tts executable is explicitly described as a playground, not production-ready, and is not the selected runtime interface.

This candidate is not yet live-validated on the owner workstation. The exact Windows/Vulkan build, model package, model license bundle and asset checksums must be pinned before release.

## Dependency and offline policy

- No AutoActor source dependency, process, HTTP client, endpoint, API token, request journal or separate repository is permitted in the target design.
- No remote TTS API, paid service or cloud fallback is added.
- Engine binaries and model weights are large third-party runtime assets and must not be committed to application Git history. Video Ware must manage their local paths, compatibility, checksums, installation/import and readiness status. The engine revision is pinned; do not use unpinned nightly downloads.
- Initial provisioning may require a deliberate download or an offline import package. After provisioning, the generation path must work with network access disabled.
- Runtime source/build provenance and third-party notices must be retained. Do not add a Git submodule or ask the user to maintain a separate checkout.

## Licensing

- Keep Video Ware's own code under its existing AGPL-3.0-only license.
- llama.cpp is MIT-licensed. Any redistributed executable/source must retain the required MIT copyright and license notices.
- The exact VoxCPM2 GGUF/model packaging license and notices must be checked when the model asset is pinned. Do not assume the license of the original upstream Python model automatically governs every converted GGUF package.
- Do not copy proprietary AutoActor code, profile catalogues, voice-reference assets or its journal format. Reimplement product requirements against the public engine contract.

## Reliability and security requirements

- Use the stable Video Ware Task ID as the local synthesis idempotency key.
- Persist a normalized payload fingerprint and engine/model identity before starting inference.
- Reuse a verified completed WAV for an identical Task ID; never launch another synthesis merely because an earlier caller timed out.
- Treat a crash after inference begins but before a verified result is journaled as requiring reconciliation. Do not blindly regenerate.
- Serialize access to the local runtime/model unless bounded concurrency is explicitly supported and tested. Unknown/stale locks fail closed and recovery is explicit/auditable.
- Spawn the process without a shell; validate all paths and arguments; bound runtime, output size and stderr; kill the process tree on timeout/cancellation where supported.
- Bind the engine to loopback only. No public listener, browser connection or remote API token.
- Validate RIFF/WAVE structure and actual sample metadata. Normalize to the Video Ware audio-ingest contract only through an explicit tested conversion.
- Preserve workspace/user authorization for reference media and output Upload records.
- Generated narration must continue through the existing Upload to full_ingest to Media pipeline. Do not create a parallel media catalogue or timeline.

## Alternatives considered

1. Keep the AutoActor HTTP service. Rejected because it requires a second custom application, service, repository, API token and runtime state.
2. Copy AutoActor source into Video Ware. Rejected because it crosses a proprietary/AGPL source boundary.
3. Implement VoxCPM2 inference from scratch in NestJS. Rejected as an unjustified reimplementation of a complex model runtime.
4. Supervise a pinned local llama.cpp runtime from the Video Ware Worker. Chosen as the smallest practical boundary: Video Ware owns lifecycle and product state; the inference process is internal and never user-managed.
5. Use a paid/cloud TTS provider. Rejected because the product is local-first and must not transmit narration text or reference audio to a third party.

## Consequences

Positive: one application repository and one product lifecycle; no AutoActor checkout, service process, API token or runtime network dependency; voice presets/references, journaling, retries and output storage become Video Ware-owned behavior; existing Task, Upload, Media and timeline remain authoritative.

Trade-offs: first installation must provision a compatible runtime and model unless supplied offline; model downloads and binary builds are large and platform-specific; VoxCPM2 execution, Windows Vulkan behavior, voice quality and resource usage require owner-workstation validation; third-party runtime and model licenses/notices must be shipped correctly.

## Acceptance gates

1. No source or runtime code path references AutoActor or autoactor.tts.v1.
2. Video Ware identifies missing/incompatible runtime/model assets without contacting another project.
3. An operator can provision the engine and model once, then disable network access.
4. A local Task synthesizes text to valid WAV through the worker-managed child process.
5. Voice-design presets and workspace-authorized reference WAVs work.
6. Same-Task replay, crash recovery, concurrency lock and permanent/transient failure paths are tested.
7. The WAV becomes exactly one normal Upload, then exactly one Media record through the existing ingest pipeline.
8. The result can be used by the current timeline and FFmpeg render path.
9. Focused/full repository tests pass on the owner workstation; live VoxCPM2/Vulkan acceptance is recorded separately.

## References

- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/multimodal/tts.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/tools/server/README.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/build.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/LICENSE