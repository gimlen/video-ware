# ADR-0001: Integrate local voice generation through AutoActor HTTP API

- **Status:** Superseded by ADR-0002 (standalone local TTS).
- **Date:** 2026-12-29

## Historical decision

This ADR records the first implementation direction for the local voiceover feature. It integrated Video Ware with a separately installed proprietary AutoActor application through autoactor.tts.v1.

That direction was implemented on the feature branch as a separate-project integration, but it does not meet the clarified product requirement: the user should work with one Video Ware application and should not have to install, configure, launch, or maintain AutoActor separately.

## Why this decision was superseded

The old design made AutoActor responsible for the voice catalogue, reference validation, VoxCPM2 process, durable request journal, replay and lock. Removing only its URL would leave the feature non-functional.

Copying AutoActor code into this AGPL-3.0-only repository is not an acceptable replacement because AutoActor is proprietary. The feature therefore needs a first-party Video Ware subsystem built around a separately licensed local inference engine.

## Retained work

The following product-level work can be retained and adapted:
- GenerateSpeech Task and dedicated BullMQ queue;
- normal Task status lifecycle and UI surface;
- deterministic Upload identity and existing StorageService usage;
- ordinary Upload to full_ingest to Media pipeline;
- Task Details and Media navigation;
- WAV validation, provenance and hash verification as requirements.

The AutoActor HTTP client, API route, bearer-token configuration, AutoActor request semantics and runtime journal are not part of the target architecture and must be removed or replaced.

## Historical implementation record

The original design used PocketBase Task ID = BullMQ job ID = AutoActor request ID. It persisted WAV files through StorageService and expected the existing Upload hook to create full_ingest. Tests were authored, but their presence did not establish that they passed. Real GPU, PocketBase, Media, timeline and FFmpeg acceptance remained owner-workstation gates.

See ADR-0002 for the current decision and acceptance requirements.