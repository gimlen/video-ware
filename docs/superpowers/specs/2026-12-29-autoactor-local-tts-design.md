# Historical design: AutoActor-backed local TTS

- **Status:** Superseded by the standalone Video Ware design.
- **Retained:** This file preserves the first implementation exploration only.

The active product requirement is one Video Ware application. The user must not install, configure, launch or maintain AutoActor or another custom application separately.

## Current authoritative design

See [ADR-0002 — native Video Ware local TTS](../../engineering/ADR-0002-standalone-local-tts.md) and [Standalone Local TTS design](./2026-12-29-standalone-local-tts-design.md).

The current design places runtime provisioning, process lifecycle, voice presets, speaker-reference ownership, request journal, idempotency, locking, WAV validation, Upload finalization and diagnostics inside Video Ware. It uses a pinned, independently licensed local inference engine managed as a Worker child process. No proprietary AutoActor source is copied into this repository.

Do not use this historical file as the current implementation contract. In case of conflict, ADR-0002, the standalone design, the standalone implementation plan and `docs/LOCAL_TTS.md` are authoritative.
