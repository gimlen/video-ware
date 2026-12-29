# Standalone local voiceover (VoxCPM2)

## Current status

Video Ware owns the TTS task, voice-design presets, runtime process lifecycle, request journal, WAV validation, Upload and Media pipeline. The worker starts and supervises a local `llama-server` child process bound only to `127.0.0.1`; users do not configure or launch a second application.

**Implementation status:** the local runtime manager, VoxCPM2 request adapter, local journal/lock, task routing and Video Ware voice presets are present on the feature branch. Runtime/model provisioning, real Windows/Vulkan compatibility, voice-reference selection, offline acceptance and live end-to-end rendering are still open. No real GPU synthesis is claimed.

## Pinned engine candidate

- Engine: `llama.cpp v1.2.0`
- Upstream commit: `7b923e60af99239b876f33c192b736623ab573cf`
- Runtime interface: `llama-server` TTS endpoint `/tts`
- Model: VoxCPM2 GGUF plus matching `mmproj` GGUF

The versioned upstream documentation describes VoxCPM2 voice design through a natural-language description at the beginning of the text and voice cloning from a speaker WAV. The current Video Ware UI uses original built-in voice-direction presets; direct user speaker-reference selection is not implemented yet.

References:
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/multimodal/tts.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/tools/server/README.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/docs/build.md
- https://github.com/ggml-org/llama.cpp/blob/v1.2.0/LICENSE

## Runtime asset layout

By default the worker expects:

```text
<LOCAL_TTS_DATA_DIR>/
  runtime/
    llama-server.exe       # Windows
    llama-server           # Linux/macOS
  models/
    VoxCPM2.gguf
    mmproj-VoxCPM2.gguf
  journal/
    <task-id>.json
    .synthesis.lock
  artifacts/
    <task-id>.wav
  logs/
    llama-server.log
```

`LOCAL_TTS_DATA_DIR` defaults to `<WORKER_DATA_DIR>/local-tts`. Executable/model paths can be overridden with `LOCAL_TTS_EXECUTABLE_PATH`, `LOCAL_TTS_MODEL_PATH` and `LOCAL_TTS_MMPROJ_PATH`. Binary builds and model weights must not be committed to application Git history. Their exact release, license bundle and checksums must be pinned by the provisioning workstream before production use.

**Provisioning is not automated yet.** The current runtime reports a clear missing-file error instead of downloading arbitrary binaries or model weights. A later setup flow must provision the pinned runtime and model into these directories, retain license notices/checksums, and verify offline readiness.

## Worker environment

| Variable | Default | Purpose |
|---|---:|---|
| `LOCAL_TTS_ENABLED` | `true` | Enables the Video Ware-managed local runtime |
| `LOCAL_TTS_DATA_DIR` | `./data/local-tts` under `WORKER_DATA_DIR` | Local TTS assets, journal and artifacts |
| `LOCAL_TTS_EXECUTABLE_PATH` | `<dataDir>/runtime/llama-server.exe` on Windows | Pinned runtime executable |
| `LOCAL_TTS_MODEL_PATH` | `<dataDir>/models/VoxCPM2.gguf` | VoxCPM2 backbone |
| `LOCAL_TTS_MMPROJ_PATH` | `<dataDir>/models/mmproj-VoxCPM2.gguf` | Matching multimodal/audio projection file |
| `LOCAL_TTS_PORT` | `38881` | Internal loopback-only process port |
| `LOCAL_TTS_GPU_LAYERS` | `99` | GPU offload request; lower if the GPU cannot fit all layers |
| `LOCAL_TTS_STARTUP_TIMEOUT_MS` | `180000` | Runtime readiness timeout |
| `LOCAL_TTS_REQUEST_TIMEOUT_MS` | `900000` | Per-synthesis timeout |
| `LOCAL_TTS_MAX_AUDIO_BYTES` | `536870912` | Maximum WAV response size (512 MiB) |
| `LOCAL_TTS_MODEL_REVISION` | `unverified-local-model` | Operator-supplied label for the exact local model package |
| `LOCAL_TTS_BACKEND` | `unknown` | Informational backend label; must be verified on the host |

The `llama-server` process binds to `127.0.0.1` and is launched by the worker without a shell. The browser does not call it. Do not map the port to a public interface or expose it through a reverse proxy.

## Task and media lifecycle

1. The authenticated Media page fetches Video Ware-owned voice presets from `/api-next/local-tts/voices`.
2. Submitting the dialog creates a normal PocketBase `generate_speech` Task.
3. BullMQ uses the Task ID as its job ID. The worker validates the Task, workspace and user identity.
4. `LocalTtsEngineService` validates the voice preset and parameter ranges, fingerprints the normalized request and acquires the OS-level synthesis lock.
5. The journal is checked before any inference. A matching completed request replays the WAV only after SHA-256 and WAV metadata checks.
6. The worker starts or reuses its managed `llama-server` process, waits for `/health`, then submits the VoxCPM2 request.
7. The result is checked as RIFF/WAVE PCM16 mono 48 kHz, bounded by the configured maximum, and saved with SHA-256 and provenance.
8. The existing orchestrator writes the artifact through `StorageService` and finalizes an ordinary Upload.
9. The existing Upload hook and `full_ingest` pipeline create/reuse the normal audio Media record. The existing timeline and FFmpeg render remain authoritative.

## Idempotency, locking and crash recovery

- The PocketBase Task ID is the stable local synthesis idempotency key.
- A deterministic fingerprint includes text, voice preset, instruction, seed, generation parameters, engine commit and model revision.
- The `running` journal record is persisted before submitting synthesis.
- A matching `completed` record replays its artifact only if the stored bytes still match the journal SHA-256 and metadata.
- Reusing a Task ID with changed inputs is a permanent conflict.
- `running`, `unknown`, `failed`, corrupt-journal, missing-artifact or orphaned-artifact states never trigger automatic regeneration.
- The OS lock is shared by worker processes using the same local TTS data directory. A competing task receives an explicitly retryable HTTP-style internal 503 error. A stale lock fails closed and requires manual inspection.
- If the worker loses contact after submitting a request, the outcome is recorded as `unknown`. BullMQ must not launch another synthesis automatically. Reconciliation must inspect the journal and artifact before the task is deliberately resumed.
- The lock and journal must live on a local filesystem. Do not assume safe lock semantics on arbitrary network filesystems.

Lock path: `journal/.synthesis.lock`.

Journal path: `journal/<task-id>.json`.

Completed artifact path: `artifacts/<task-id>.wav`.

Do not delete a journal, stale lock or orphaned WAV as a routine retry mechanism. Preserve them for diagnosis and reconcile them together.

## Verification boundaries

Repository tests cover the adapter, WAV validator, journal replay, fingerprint conflicts, unknown-result blocking, lock collision, Upload lifecycle and worker retry policy. Their presence does not mean they have passed.

Owner-workstation acceptance still needs to verify:

1. Provision exact pinned engine/model assets with license notices and checksums.
2. Confirm Worker startup readiness and graceful process shutdown.
3. Run real VoxCPM2 voice design on the target Windows/Vulkan host; inspect the WAV and provenance.
4. Repeat with user-authorized speaker reference audio after that feature is implemented.
5. Disable network access and repeat generation to prove offline operation.
6. Verify Task → Upload → full_ingest → Media, then preview and render via the existing timeline/FFmpeg path.
7. Verify same-Task replay without duplicate synthesis, as well as manual reconciliation after an unknown outcome.