# Standalone local voiceover (VoxCPM2)

## Current status

Video Ware owns the TTS task, voice-direction presets, runtime process lifecycle, request journal, WAV validation, Upload and Media pipeline. The worker starts and supervises a local `llama-server` child process bound only to `127.0.0.1`; users do not configure or launch a second application.

The branch now contains an automated Windows provisioning script, pinned runtime/model metadata checks, worker-managed process startup, the local synthesis journal, the voice preset endpoint and Task/Upload integration. The provisioning script has not yet been executed on the owner workstation. Windows/Vulkan compatibility, actual speech generation, offline acceptance and live Media/timeline/render remain unverified.

## Exact pinned assets

**Inference engine**

- Project: `ggml-org/llama.cpp`
- Version: `v1.2.0`
- Commit: `7b923e60af99239b876f33c192b736623ab573cf`
- Build target: `llama-server`
- Build backend: Vulkan
- License: MIT

**Model package**

- Project: `ggml-org/VoxCPM2-GGUF`
- Revision: `7ea3060b0878d56dc14325b24daadd18de7a943c`
- License: Apache-2.0 according to the upstream GGUF repository metadata.
- Main model: `VoxCPM2-BF16.gguf`
- Main model SHA-256: `64443012f0818a4397af4834d0203414103f97b2f8d3508f34a77f750d796eb8`
- Audio mmproj: `mmproj-VoxCPM2-BF16.gguf`
- mmproj SHA-256: `2d0be367461d11e12a8544487491936a8f1d61d70d5313bb25dd50a4693be2ee`

The pair occupies approximately 5 GB on disk. The worker verifies both checksums before starting the process. Do not mix quantizations, substitute another revision, or rename a different asset into these paths.

Upstream references:
- https://github.com/ggml-org/llama.cpp/tree/v1.2.0
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/multimodal/tts.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/tools/server/README.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/build.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/LICENSE
- https://huggingface.co/ggml-org/VoxCPM2-GGUF/tree/7ea3060b0878d56dc14325b24daadd18de7a943c

The versioned TTS documentation describes voice design through a natural-language description at the beginning of the text and voice cloning from a speaker WAV. The Video Ware UI offers original built-in voice-direction presets and can also select an existing WAV/MP3/FLAC Audio Media record from the current workspace. The worker revalidates the Media/Upload relationship, workspace identity, duration, file size, extension and actual file header, computes SHA-256, then sends the reference as the multipart `speaker_ref` field. The local journal binds the Task ID to both the reference Media ID and reference SHA-256. Direct upload from the narration dialog is not implemented; add the audio to the workspace through the normal upload flow first.

## One-time provisioning

The repository provisions the engine and model directly into Video Ware's own data root. It does not create another user-managed application, service, repository or Git submodule.

Requirements on the Windows x64 build machine:
- Git on PATH; CMake on PATH, in the selected Visual Studio 2022 installation, or supplied explicitly through `-CMakePath`;
- Visual Studio 2022 with the Desktop development with C++ workload and MSVC x64 tools;
- Vulkan SDK installed, with `VULKAN_SDK` set and `Include/vulkan/vulkan.h`, `Lib/vulkan-1.lib` and `Bin/glslc.exe` present.

Run from the Video Ware repository root.

For a machine that already has the pinned runtime and model assets:

```powershell
.\scripts\provision-local-tts.ps1 -DataDir "$PWD\data\local-tts"
```

This path is local-only. It verifies the existing runtime/model state and does not require Git or contact an external repository.

For the one-time bootstrap on a clean machine, network access must be explicitly enabled:

```powershell
.\scripts\provision-local-tts.ps1 -AllowNetworkBootstrap -DataDir "$PWD\data\local-tts"
```

The bootstrap then:
1. Clones the exact `v1.2.0` llama.cpp source tag into the Video Ware data directory and verifies its exact commit and clean worktree.
2. Configures CMake for the Vulkan backend and the `llama-server` target, then builds it with Visual Studio 2022.
3. Copies the runtime files into the app-managed `runtime` directory and writes `runtime.manifest.json` with the exact engine version, commit, backend, executable SHA-256 and SHA-256 for every runtime file (including DLL dependencies).
4. Downloads the two BF16 model files from the pinned GGUF revision and verifies both expected SHA-256 values before moving them into `models`.
5. Writes the model license/source notice alongside the weights.

The script never overwrites an existing runtime/model file. If it finds a mismatched asset, incomplete staging directory, dirty source checkout or incompatible existing build directory, it stops and leaves the data in place for inspection.

After the one-time bootstrap completes, Worker generation and repeat provisioning do not need Internet access. The runtime binary, engine source, model weights, journal, artifacts and logs remain under the local data root and are not committed to application Git.

## Runtime asset layout

```text
<LOCAL_TTS_DATA_DIR>/
  source/
    llama.cpp/                 # pinned source checkout, created only by explicit one-time bootstrap
  build/
    llama.cpp-v1.2.0-7b923e60/ # CMake build output/cache
  runtime/
    llama-server.exe
    runtime.manifest.json          # schema v2: hash manifest for every runtime file
    LLAMA-CPP-LICENSE.txt
    ...runtime DLLs...
  models/
    VoxCPM2-BF16.gguf
    mmproj-VoxCPM2-BF16.gguf
    MODEL-NOTICES.txt
  journal/
    <task-id>.json
    .runtime.lock              # held by the one Worker process owning this root
    .synthesis.lock            # held during one synthesis
  artifacts/
    <task-id>.wav
  logs/
    llama-server.log
```

## Worker environment

| Variable | Default | Purpose |
|---|---:|---|
| `LOCAL_TTS_ENABLED` | `true` | Enables the Video Ware-managed local runtime |
| `LOCAL_TTS_DATA_DIR` | `./data/local-tts` under `WORKER_DATA_DIR` | Runtime, models, journal and artifacts |
| `LOCAL_TTS_EXECUTABLE_PATH` | `<dataDir>/runtime/llama-server.exe` | Runtime executable override, still checked against manifest |
| `LOCAL_TTS_MODEL_PATH` | `<dataDir>/models/VoxCPM2-BF16.gguf` | Main VoxCPM2 model path override, still checked against pinned SHA |
| `LOCAL_TTS_MMPROJ_PATH` | `<dataDir>/models/mmproj-VoxCPM2-BF16.gguf` | Matching mmproj path override, still checked against pinned SHA |
| `LOCAL_TTS_PORT` | `38881` | Internal loopback-only process port |
| `LOCAL_TTS_GPU_LAYERS` | `99` | GPU offload request; lower if the GPU cannot fit all layers |
| `LOCAL_TTS_STARTUP_TIMEOUT_MS` | `180000` | Runtime readiness timeout |
| `LOCAL_TTS_REQUEST_TIMEOUT_MS` | `900000` | Per-synthesis timeout |
| `LOCAL_TTS_MAX_AUDIO_BYTES` | `536870912` | Maximum WAV response size (512 MiB) |

The engine version/commit, model revision/hashes and required backend are pinned in Video Ware source code, not user-overridable environment values. Worker validates `runtime.manifest.json`, executable SHA-256, model SHA-256 and mmproj SHA-256 before launching inference.

The `llama-server` process binds to `127.0.0.1`, is launched by the worker without a shell, and is started with llama.cpp's `--offline` mode. The browser does not call it. Do not map the port to a public interface or expose it through a reverse proxy.

## Task and media lifecycle

1. The authenticated Media page fetches Video Ware-owned voice presets from `/api-next/local-tts/voices`.
2. Submitting the dialog creates a normal PocketBase `generate_speech` Task.
3. BullMQ uses the Task ID as its job ID. The worker validates the Task, workspace and user identity.
4. `LocalTtsEngineService` validates the voice preset and parameter ranges, fingerprints normalized inputs and acquires the exclusive local lock file.
5. The journal is checked before inference. A matching completed request replays the WAV only after SHA-256 and WAV metadata checks.
6. The worker starts or reuses its managed `llama-server` child process. Before submitting narration, it requires the child log to contain the exact successful loopback bind address, then checks `/health` and verifies `/props.model_path` matches the pinned model. A healthy response from an unrelated process on the local port is not accepted. The log is truncated under the exclusive runtime lock before each new process start so stale listener messages cannot satisfy readiness.
7. The result is checked as RIFF/WAVE PCM16 mono 48 kHz, bounded by the configured maximum, and saved with SHA-256 and provenance.
8. The existing orchestrator writes the artifact through `StorageService` and finalizes an ordinary Upload.
9. The existing Upload hook remains the normal producer of `full_ingest`. After Upload finalization, the narration orchestrator also calls the idempotent `TaskMutator.ensureFullIngestTask` fallback: it reuses an active/latest successful task, or creates a new task after a failed/canceled/missing attempt. This closes the hook's logged-and-swallowed task-creation failure path without creating Media directly. The existing ingest orchestrator remains the only owner of Media creation; the existing timeline and FFmpeg render remain authoritative.

## Idempotency, locking and crash recovery

- The PocketBase Task ID is the stable local synthesis idempotency key.
- A deterministic fingerprint includes text, voice preset, instruction, seed, generation parameters, engine commit and model revision.
- The `running` journal record is persisted before submitting synthesis.
- A matching `completed` record replays its artifact only if the stored bytes still match the journal SHA-256 and metadata.
- Reusing a Task ID with changed inputs is a permanent conflict.
- `running`, `unknown`, `failed`, corrupt-journal, missing-artifact or orphaned-artifact states never trigger automatic regeneration. Unknown/reconciliation states preserve the queued Upload; only confirmed permanent errors fail it.
- Exactly one Worker process may own a given `LOCAL_TTS_DATA_DIR`. Its runtime manager holds `journal/.runtime.lock` for the lifetime of the child process, preventing a second Worker from trying to bind another `llama-server` to the same port. A second Worker fails closed with a non-retryable ownership error.
- A separate `journal/.synthesis.lock` serializes individual inference requests. A competing synthesis receives an explicitly retryable `503`.
- Both locks use exclusive file creation (`open(..., 'wx')`); they are not kernel advisory locks and are not automatically released after a process crash. Inspect PID/token/timestamp and verify no matching Worker or `llama-server` remains before removing a stale lock manually.
- The runtime lock is released only after the managed child process has exited. If it does not exit after graceful/forced termination, the lock remains in place to prevent a second process from taking the port.
- If the worker loses contact after submitting a request, the engine marks the journal `unknown` and exposes `outcomeUnknown=true` separately from BullMQ retryability. BullMQ must not launch another synthesis automatically, and the narration Upload remains `QUEUED` rather than being marked `FAILED`. A same-Task manual reconciliation/replay may reuse a `completed` journal; an `unknown` journal remains blocked until its journal/artifact are inspected. Confirmed permanent input/contract errors mark only a still-`QUEUED` Upload as `FAILED`; `PROCESSING`, `UPLOADED` and `READY` are never downgraded.
- The lock and journal must live on a local filesystem. Do not assume safe lock semantics on arbitrary network filesystems.

Runtime ownership lock: `journal/.runtime.lock` (one Worker per data root).

Synthesis lock: `journal/.synthesis.lock` (one active generation).

Journal path: `journal/<task-id>.json`.

Completed artifact path: `artifacts/<task-id>.wav`.

Do not delete a journal, stale lock or orphaned WAV as a routine retry mechanism. Preserve them for diagnosis and reconcile them together.

## Verification boundaries

Focused tests are authored for the adapter, WAV validator, journal replay, fingerprint conflicts, unknown-result blocking, lock collision, runtime preflight, Upload lifecycle and worker retry policy. Their presence does not mean they have passed.

Owner-workstation acceptance still needs to verify:

1. Run the provisioning script and check its exact exit code, engine manifest and model hashes.
2. Confirm Worker startup readiness and graceful process shutdown.
3. Run real VoxCPM2 voice design on the target Windows/Vulkan host; inspect the WAV and provenance.
4. Repeat with WAV, MP3 and FLAC Audio Media references from the same workspace; verify the worker rejects cross-workspace IDs, non-audio media, unsupported extensions, invalid bytes, over-30-second references and files over 32 MiB.
5. Disable network access and repeat generation to prove offline operation.
6. Verify Task → Upload → full_ingest → Media, then preview and render via the existing timeline/FFmpeg path.
7. Verify same-Task replay without duplicate synthesis, as well as manual reconciliation after an unknown outcome.