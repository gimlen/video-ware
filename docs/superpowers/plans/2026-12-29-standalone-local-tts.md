# Standalone Local TTS — implementation and verification plan

**Snapshot date:** 2026-12-29  
**Canonical repository:** `gimlen/video-ware`  
**Branch:** `feat/autoactor-local-tts`  
**Status:** Standalone worker/runtime implementation and provisioning script are committed; owner-host provisioning, tests and live acceptance are pending.

> `IMPLEMENTED IN REPO` means code is present. `AUTHORED — NOT RUN` means tests exist but no execution result was received. `OWNER ACCEPTANCE OPEN` means runtime or product behavior has not been verified on the owner's Windows host.

## Goal

Generate local narration as normal editable audio media using a TTS engine fully managed by Video Ware. Users must not need a separate AutoActor application, service, repository, runtime configuration or API token.

## Immutable constraints

- Keep `main` and `make-ware/video-ware` untouched. Continue on `feat/autoactor-local-tts`.
- Do not copy proprietary AutoActor source or assets into Video Ware.
- No paid/cloud TTS, remote fallback or network request during synthesis.
- No user-managed second app: the Worker owns the inference process lifecycle.
- No second task store, media catalogue, storage layout or timeline.
- Use PocketBase Task ID as the stable idempotency key.
- Never blindly synthesize again after unknown outcome, interrupted journal or orphaned artifact.
- Model weights and generated runtime binaries are not committed to Git.
- Never merge PR #1 without explicit owner approval.

## Workstreams and current state

| # | Workstream | Current implementation | Verification / owner status |
|---|---|---|---|
| 1 | Engine pinning and provisioning | **IMPLEMENTED IN REPO** — llama.cpp v1.2.0 commit, VoxCPM2 GGUF revision/hashes, Windows/Vulkan PowerShell provisioner, runtime manifest, notices | **OWNER RUN OPEN** — prerequisites/build/download not executed on workstation |
| 2 | Runtime process manager | **IMPLEMENTED IN REPO** — file/hash/manifest preflight, loopback child-process startup, health polling, timeout, log capture and shutdown | **AUTHORED — NOT RUN**; real server startup/GPU still open |
| 3 | Video Ware TTS gateway | **IMPLEMENTED IN REPO** — VoxCPM2 `/tts` adapter, preset voice design, seed/flow/CFG/temp, bounded WAV read and metadata validation | **AUTHORED — NOT RUN**; real response format and quality unverified |
| 4 | Voice/profile ownership | **IMPLEMENTED IN REPO** — original Video Ware voice-direction presets; authenticated list of same-workspace audio Media; UI selection of existing WAV/MP3/FLAC references; worker revalidates Media/Upload ownership, format, size, duration and SHA-256; engine sends multipart `speaker_ref` and journals reference provenance | **AUTHORED — NOT RUN**. Direct upload from the narration dialog is not included; use an audio item already ingested into the workspace |
| 5 | Idempotency and recovery | **IMPLEMENTED IN REPO** — deterministic fingerprint, durable journal, completed replay, SHA check, exclusive-create lock, fail-closed unknown/conflict/orphan handling | **AUTHORED — NOT RUN**; stale runtime/synthesis lock recovery remains manual and explicit |
| 6 | Product pipeline | **IMPLEMENTED IN REPO** — existing speech Task/queue/UI/Upload orchestration adapted to local engine; ordinary full_ingest/Media/Timeline retained | **AUTHORED — NOT RUN**; live PocketBase/Media/timeline/render open |
| 7 | Verification and live acceptance | Local verification/provisioning scripts and focused test files present | **NOT COMPLETE** — no user-local test output or real GPU/media acceptance received |

**MVP counter: 0/7 accepted/verified.** Workstreams 1–6 have implementation code; workstream 4 supports selection of existing workspace audio but does not upload a new reference directly from the dialog. None is accepted until the relevant repository checks and owner-runtime evidence are available.

## Pinned engine and model assets

- llama.cpp `v1.2.0`, commit `7b923e60af99239b876f33c192b736623ab573cf`, MIT.
- Build target `llama-server`, Windows x64 Vulkan.
- `ggml-org/VoxCPM2-GGUF@7ea3060b0878d56dc14325b24daadd18de7a943c`, Apache-2.0 per upstream repository metadata.
- `VoxCPM2-BF16.gguf`, SHA-256 `64443012f0818a4397af4834d0203414103f97b2f8d3508f34a77f750d796eb8`.
- `mmproj-VoxCPM2-BF16.gguf`, SHA-256 `2d0be367461d11e12a8544487491936a8f1d61d70d5313bb25dd50a4693be2ee`.

The worker verifies the runtime manifest/executable hash and both model hashes before process startup. Do not replace these files or change the model revision without updating the pin and tests.

## Provisioning command

From repository root on Windows x64:

```powershell
.\scripts\provision-local-tts.ps1 -DataDir "$PWD\data\local-tts"
```

Required tools: Git, CMake >=3.22.1, Visual Studio 2022 C++ Desktop workload, Vulkan SDK with `VULKAN_SDK`, Vulkan headers/library and `glslc.exe`. The script clones the pinned source into the Video Ware data root, builds `llama-server`, verifies the tag commit, downloads the pinned model pair, verifies hashes and writes notices/manifest. It does not modify existing runtime/model files with mismatched hashes.

Provisioning has not been run yet. The initial fetch/build requires Internet access; generation should work offline afterward.

## Verification levels

1. Repository checks: focused Vitest, TypeScript, Prettier, PowerShell syntax and `git diff --check`. Owner runs on Windows; do not claim passed without returned output tied to exact HEAD.
2. Provisioning: run the script once; verify toolchain, exact llama.cpp commit, manifest, executable SHA and two model SHA values.
3. Runtime: worker-managed process starts, `/health` readiness is reported, process exit/timeouts and graceful shutdown work.
4. Offline: disable network after provisioning and generate successfully.
5. Model: real VoxCPM2 voice-design request; verify sample rate, channels, duration, waveform and SHA-256. The current adapter expects PCM16 mono 48 kHz; confirm before acceptance.
6. Product: Task → Upload → `full_ingest` → Media, then timeline placement, preview and FFmpeg render.
7. Reliability: same-ID completed replay; mismatched payload conflict; crash/unknown recovery; concurrent lock; cancellation and stale lock behavior.

## Rules for completion

- A source file or test file existing is not evidence that it passed.
- A fake runtime adapter test is not a real GPU synthesis acceptance.
- A completed Task is not proof that the WAV is visible as Media.
- A valid WAV is not proof that timeline preview and FFmpeg export work.
- Record exact branch, HEAD, command, exit code and relevant output for each owner-run gate.
- No merge, deployment, destructive cleanup, paid service or change to `main` without explicit owner approval.