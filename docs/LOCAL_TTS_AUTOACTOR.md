# Local voiceover with AutoActor

## Scope and architecture

Video Ware requests speech generation from a separate AutoActor process through the versioned `autoactor.tts.v1` HTTP contract. AutoActor owns reference validation and VoxCPM2 execution. Video Ware owns the Task, Upload, Media record, storage path, editor, timeline, and final render.

The worker validates the audio as uncompressed PCM16 mono 48 kHz WAV, checks the response request/profile IDs and SHA-256 values, and stores the bytes through the existing `StorageService`. The normal Upload → `full_ingest` → Media flow creates the Media record. No alternate timeline or storage subsystem is introduced.

## Configuration

Video Ware worker environment:

| Variable | Default | Purpose |
|---|---:|---|
| `AUTOACTOR_TTS_ENABLED` | `false` | Enables the worker client and voiceover task path |
| `AUTOACTOR_TTS_BASE_URL` | `http://127.0.0.1:8765` | AutoActor base URL, reachable from the worker process |
| `AUTOACTOR_TTS_API_TOKEN` | empty | Server-side bearer token; required by the worker config for non-loopback destinations |
| `AUTOACTOR_TTS_TIMEOUT_MS` | `1000000` | HTTP request timeout in milliseconds |

A configured non-empty worker token must satisfy the Video Ware environment schema (minimum 16 characters). An empty token is allowed for loopback-only use; the worker client rejects a non-loopback AutoActor URL unless a token is configured. Never put this value in a `NEXT_PUBLIC_*` variable or browser code.

AutoActor environment:

| Variable | Default | Purpose |
|---|---|---|
| `AUTOACTOR_BIND_HOST` | `127.0.0.1` | Listener address; keep loopback for same-host use |
| `AUTOACTOR_TTS_API_TOKEN` | empty | Bearer token for the TTS API; required for a non-loopback bind |
| `AUTOACTOR_ALLOWED_HOSTS` | loopback names | Comma-separated Host header hostnames allowed by the server |
| `AUTOACTOR_VOXCPM2_CLI` | required | Local VoxCPM2 executable |
| `AUTOACTOR_VOXCPM2_BASE_GGUF` | required | Local base model path |
| `AUTOACTOR_VOXCPM2_ACOUSTIC_GGUF` | required | Local acoustic model path |
| `AUTOACTOR_VOXCPM2_OUTPUT_DIR` | OS temp directory | WAV/journal and CLI output directory |
| `AUTOACTOR_VOXCPM2_TIMEOUT_SECONDS` | `900` | Local CLI generation timeout |

The AutoActor API token must be the same value configured for the Video Ware worker. Keep it secret and use a long random value. AutoActor's CLI already reads the bind/token/allowlist variables in `serve()`.

## Same-host setup

When the worker and AutoActor run on the same host network namespace, leave AutoActor on loopback and use port 8765:

```powershell
$env:AUTOACTOR_BIND_HOST = "127.0.0.1"
python -m autoactor.cli ui --port 8765
```

Video Ware worker:

```dotenv
AUTOACTOR_TTS_ENABLED=true
AUTOACTOR_TTS_BASE_URL=http://127.0.0.1:8765
AUTOACTOR_TTS_API_TOKEN=
AUTOACTOR_TTS_TIMEOUT_MS=1000000
```

The default AutoActor CLI chooses an ephemeral port when no port is supplied; specify `--port 8765` to match the Video Ware default URL.

## Container or separate-host setup

`127.0.0.1` always refers to the process/container making the request. When the worker runs in a container, set `AUTOACTOR_TTS_BASE_URL` to an address that the worker container can reach (for example, a host-gateway name where the container runtime provides one).

For a non-loopback AutoActor listener, set all three variables on the AutoActor host:

```powershell
$env:AUTOACTOR_BIND_HOST = "0.0.0.0"
$env:AUTOACTOR_TTS_API_TOKEN = "<same-long-random-token-as-worker>"
$env:AUTOACTOR_ALLOWED_HOSTS = "host.docker.internal"
python -m autoactor.cli ui --port 8765
```

Set `AUTOACTOR_TTS_BASE_URL` in Video Ware to the same reachable host name and port. `AUTOACTOR_ALLOWED_HOSTS` contains hostnames only, without scheme or port, and must match the HTTP Host header sent by the worker.

**Security limitation:** AutoActor's non-loopback mode is TTS-API-only: requests to the browser UI and project-management API routes return 403. The TTS endpoints require bearer authentication. AutoActor serves plain HTTP and has no built-in TLS. Use this only on a trusted private network/VPN with a host firewall restricted to the worker. Do not expose the port to the public Internet. For an untrusted network, add a separately managed TLS/authenticated reverse-proxy boundary rather than exposing the raw listener.

TTS HTTP API requests sharing the same `AUTOACTOR_VOXCPM2_OUTPUT_DIR` are serialized across cooperating AutoActor server processes by an OS-managed advisory lock stored as `.autoactor-tts-api.lock` in that directory. The lock is held from request-journal inspection through synthesis or replay and response preparation; the OS releases it when the owning process exits. A competing API request receives HTTP `503` with `X-AutoActor-Retryable: true` and `Retry-After: 60`. `/api/tts/health` probes the same lock and reports `busy=true` while another process holds it. All API instances must resolve to the same local output directory for this guarantee. This lock does **not** coordinate legacy UI/project generation routes running in separate processes; until those entry points use the same lock, run one AutoActor server process per runtime. The lock is not a distributed lock for arbitrary network filesystems.

## Task and media lifecycle

- The Media page lists the usable/available voice profiles through the authenticated Next.js proxy `/api-next/local-tts/voices`; the browser never receives the AutoActor token.
- Submitting the dialog creates a `generate_speech` PocketBase Task. The worker queues it on `SPEECH` with `jobId = task.id`.
- The Task ID is also the AutoActor `request_id`. Retries do not create a new ID.
- The worker creates/reuses an Upload in `queued`, obtains a validated WAV, writes it to the deterministic storage path, and updates the Upload with `externalPath`, `size`, `bytesUploaded`, and `status=uploaded`.
- The narration Upload lookup is scoped by workspace, user, and task-derived filename. A retry reuses that Upload and does not downgrade `PROCESSING` or `READY` if the normal ingest path has already advanced it.
- A permanent AutoActor/contract error marks a still-queued Upload `failed`; an already-uploaded or ready record is not downgraded. Transient/unknown-outcome failures leave the queued Upload available for a same-ID retry.
- The existing PocketBase Upload hook verifies file completeness and creates a `full_ingest` Task. The existing `IngestOrchestratorService` creates/reuses Media and fans out the normal processing tasks.
- The resulting WAV is ordinary audio Media. The current UI does not place it automatically on the timeline; add it to the timeline through the existing editor flow.

## Retry and idempotency contract

- Runtime currently synthesizing another request, including in another cooperating AutoActor API process: AutoActor returns HTTP 503 with `Retry-After: 60` and `X-AutoActor-Retryable: true`. BullMQ may retry the same Task ID.
- The UI voice-catalog proxy reports the API's lock-aware `busy` state and disables task submission while the runtime is busy. A race after catalogue load is still handled by the worker's same-ID retry.
- Network timeout/connection loss: outcome can be unknown. Retry with exactly the same Task ID/request ID; AutoActor replays a completed result or reports that the journal needs reconciliation.
- Completed request journal: AutoActor validates the saved WAV digest/metadata and replays the stored artifact rather than regenerating.
- Request ID with different inputs, failed/incomplete journal, corrupted artifact, invalid profile/reference, or other permanent HTTP error: no automatic regeneration. The speech processor converts non-retryable client errors into BullMQ `UnrecoverableError`, and the Task becomes `FAILED`.
- Do not manually delete journal files or reuse the same request ID with changed text, voice, seed, or generation parameters. Reconcile the original Task/journal first.

## API contract at a glance

AutoActor endpoints:

- `GET /api/tts/health`
- `GET /api/tts/catalog`
- `POST /api/tts/synthesize`

Contract name: `autoactor.tts.v1`. Request details, response headers, status codes, journal behavior, and security controls are specified in AutoActor's `docs/LOCAL_TTS_API.md`.

## Acceptance checklist

Repository/unit/contract checks do not prove the live workflow. Owner-workstation acceptance must verify:

1. AutoActor health and voice catalogue are available to the worker.
2. A real request generates one WAV with expected voice profile, seed, format, and SHA metadata.
3. The Video Ware Task transitions to success or a precise terminal failure.
4. Upload reaches `uploaded` with the correct byte count and deterministic storage path.
5. The existing hook creates one `full_ingest` task, and the normal ingest path creates one Media record.
6. The WAV appears in the Media page and plays/preview correctly.
7. The user can add it to the existing timeline and complete an FFmpeg render.

Until that run is observed, describe the path as implemented but not end-to-end verified.
