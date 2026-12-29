# ADR-0001: Integrate local voice generation through AutoActor HTTP API

- **Status:** Accepted for the current integration branch; live deployment acceptance is pending.
- **Date:** 2026-12-29
- **Owners:** Video Ware application owner / AutoActor application owner

## Context

Video Ware needs a local voiceover-generation workflow that results in normal audio Media and remains editable in its existing timeline. AutoActor already owns reference-driven VoxCPM2 execution and is maintained as a separate proprietary application. Video Ware is AGPL-3.0-only.

The integration must preserve the existing Video Ware source of truth: PocketBase Tasks, Uploads and Media, BullMQ worker lifecycle, configured local/S3 storage, Media library, timeline, and FFmpeg render. It must not duplicate project storage or create a second editor timeline.

## Decision

Use AutoActor as a separate local HTTP service and communicate only through the versioned `autoactor.tts.v1` contract.

Video Ware:
- creates a `generate_speech` PocketBase Task;
- routes it to the BullMQ `SPEECH` queue with stable `jobId = task.id`;
- sends the same Task ID as AutoActor `request_id`;
- validates response contract, WAV bytes/format, request/profile identifiers, and hashes;
- persists WAV through the existing `StorageService`;
- finalizes a normal Upload and uses the existing Upload → full-ingest → Media flow.

AutoActor:
- owns the voice catalogue and reference validation;
- owns VoxCPM2 runtime invocation;
- owns the durable request journal and completed WAV artifact;
- replays a verified completed request for the same ID rather than synthesizing again.

Permanent input, profile, reference, provenance, or journal errors are not retried automatically. Busy-runtime responses are explicitly retryable. Transport failures with unknown outcomes may retry only using the same stable request ID.

When AutoActor is bound beyond loopback, it requires bearer authentication and exposes only the TTS API routes. The UI and project routes are denied. Because the API uses HTTP without built-in TLS, non-loopback use is restricted to a trusted private network/VPN with host firewall controls.

## Alternatives considered

1. **Copy AutoActor implementation into Video Ware.** Rejected: it crosses the repository license boundary, duplicates runtime ownership, and couples separate release/test cycles.
2. **Add a new Video Ware speech engine.** Rejected for this scope: it would duplicate or bypass AutoActor's existing voice-reference and local VoxCPM2 ownership.
3. **Use a paid/cloud TTS provider.** Rejected for this scope: it would violate the local-first/no-paid-API requirement and send text/audio requests outside the local environment.
4. **Create a separate narration library/timeline.** Rejected: Video Ware already has Upload, Media and timeline concepts; a second source of truth is unnecessary.

## Consequences

Positive:
- Both repositories and licenses remain separate.
- Video Ware receives a normal media asset that can be used by the current editor/render pipeline.
- The Task ID and AutoActor request ID provide a stable idempotency key.
- Existing storage and ingestion logic remain authoritative.
- Runtime can remain local, with no paid TTS API.

Trade-offs and current limits:
- AutoActor must be running and reachable by the worker.
- A non-loopback deployment needs token configuration, a private trusted network, Host allowlist, and firewall rules; no TLS is included.
- TTS HTTP API requests that share the same AutoActor output/journal directory are serialized with an OS-managed advisory lock. A competing API request receives an explicitly retryable `503`; health reports the shared runtime as busy. The guarantee depends on every API instance resolving to the same local output directory.
- The lock does not yet coordinate legacy UI/project generation entry points across separate server processes. Until those entry points share the lock, operate one AutoActor server process per runtime. The API lock is not a distributed lock for arbitrary network filesystems.
- Word-level alignment, subtitles, speaker diarization, automatic timeline placement, and automatic clip timing are out of scope.
- Network timeout outcomes require same-ID retry/replay or manual journal reconciliation; a new request ID must not be used to bypass uncertainty.
- Automated tests with fake adapters do not prove a real owner-workstation VoxCPM2 run.

## Revisit when

Reconsider this ADR if legacy UI/project generation routes must run concurrently across multiple AutoActor processes, multiple independent runtimes/workers are required, the shared output directory moves to a network filesystem, the API needs TLS or a broader authenticated network perimeter, legal/licensing constraints change, or the product requires word-level timing/captions/automatic timeline placement.

## Related documents

- [AutoActor integration design](../superpowers/specs/2026-12-29-autoactor-local-tts-design.md)
- [Local AutoActor TTS operation](../LOCAL_TTS_AUTOACTOR.md)
- [Engineering rules](AI_DEVELOPMENT_RULES.md)
- [Project profile](PROJECT_PROFILE.md)
