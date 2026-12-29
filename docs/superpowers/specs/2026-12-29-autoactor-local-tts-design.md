# Local AutoActor TTS Integration — Design

**Date:** 2026-12-29  
**Status:** Approved implementation direction, based on the owner's instruction to begin implementation.

## Intent

Add local voice-over generation to the Video Ware editor by using the existing AutoActor project as a separately installed local speech service. The generated WAV must become ordinary Video Ware media so the user can place, trim, mix and render it on the existing timeline.

## Goals

- Use the existing local AutoActor/VoxCPM2 runtime; no paid or remote API is required.
- Keep AutoActor a separate project and avoid copying its proprietary source into the AGPL Video Ware fork.
- Send a stable Video Ware task ID as the AutoActor idempotency key.
- Preserve WAV hash, voice profile, model/runtime revision and synthesis measurements.
- Store the WAV through Video Ware's existing local/S3 storage and Upload → full_ingest → Media path.
- Keep the existing timeline, editor and FFmpeg renderer as the single source of truth.

## Non-goals for this slice

- Reimplementing VoxCPM2 or embedding the AutoActor Python application in the Node worker.
- Adding a second timeline or a new media storage model.
- Automatically generating or inserting a complete montage.
- Claiming word-level timing or captions from AutoActor's current WAV-only contract. Timing/alignment is a separate later capability.
- Enabling any cloud TTS fallback by default.

## Constraints

- gimlen/video-ware is the writable fork; main and make-ware/video-ware upstream remain untouched.
- Video Ware is AGPL-3.0-only. AutoActor is marked proprietary / all rights reserved. Integration is over a documented local HTTP contract; no source files are copied between repositories.
- AutoActor defaults to loopback. Non-loopback binding requires a bearer token and explicit Host allowlist.
- The API accepts only approved/usable voice profiles with locally available, hash-verified reference WAVs.
- Generated audio is validated as RIFF/WAVE PCM16 mono 48 kHz and hash-checked before being written to Video Ware storage.
- Unknown TTS outcomes are not re-synthesized blindly. The same request ID replays only a durably completed, hash-verified artifact; incomplete journals require manual reconciliation.
- Generated audio becomes a regular Audio Upload. Video Ware's existing full-ingest hook creates the Media record.

## Approaches considered

1. **Copy AutoActor's VoxCPM2 adapter into Video Ware.** Rejected: it duplicates a separately maintained runtime and copies proprietary source into an AGPL project.
2. **Launch VoxCPM2 directly from the Node worker.** Rejected: it couples Video Ware to Python model/runtime details and bypasses AutoActor's voice-profile validation, durable attempts and provenance.
3. **Use AutoActor as a local HTTP speech service.** Chosen: keeps projects and licenses separate, makes the TTS implementation replaceable, and uses AutoActor's established local CLI adapter and validated voice catalog.

## Architecture

~~~text
Video Ware UI
  -> GenerateSpeech task (PocketBase)
  -> BullMQ speech queue (jobId = Task ID)
  -> local AutoActor HTTP client
  -> AutoActor /api/tts/synthesize
  -> VoxCPM2 CLI -> validated WAV + provenance
  -> Video Ware StorageService
  -> Upload(status=uploaded)
  -> existing full_ingest hook
  -> Media(type=audio)
  -> existing timeline / FFmpeg render
~~~

The Task ID is stable across queue retries and is the AutoActor request ID. A successful AutoActor result is replayed from its local journal if the first HTTP response was lost. A failed or interrupted AutoActor journal is not automatically regenerated.

## Open boundaries

- The first slice creates an Audio Upload. The UI for selecting a voice profile and creating narration tasks is a separate front-end task.
- Audio-to-word alignment and captions require a later timing contract; the source transcript timestamps are not a substitute for synthesized speech timing.
- The owner workstation must verify a real VoxCPM2 request before the integration can be called live-accepted.
