# Historical plan: separate AutoActor TTS integration

- **Status:** Superseded by the standalone Video Ware implementation plan.
- **Retained:** This file preserves the original exploration/history only.
- **Do not use:** Its workstream statuses, implementation checklist, or architecture as current project guidance.

The product decision changed: Video Ware now owns the TTS runtime, provisioning, voice presets, local journal, locking, WAV validation and process lifecycle. A separate AutoActor application/service is no longer part of the target architecture.

## Current authoritative documents

- [ADR-0002 — native Video Ware local TTS](../../engineering/ADR-0002-standalone-local-tts.md)
- [Standalone Local TTS design](../specs/2026-12-29-standalone-local-tts-design.md)
- [Standalone Local TTS implementation and verification plan](./2026-12-29-standalone-local-tts.md)
- [Local TTS operations](../../LOCAL_TTS.md)

The original AutoActor HTTP integration ADR remains as historical rationale in [ADR-0001](../../engineering/ADR-0001-local-autoactor-tts.md). Do not restore its HTTP client, bearer-token configuration, external voice catalogue, or second-project runtime dependency.
