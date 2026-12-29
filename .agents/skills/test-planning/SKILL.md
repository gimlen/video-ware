---
name: video-ware-test-planning
description: Build a risk-based verification matrix for Video Ware changes across shared schemas, PocketBase, worker queues, storage, browser UI, and live media rendering.
---

# Video Ware test planning

1. Read acceptance criteria, profile, relevant ADR, changed code, and existing tests/scripts.
2. Convert every critical requirement into an observable state or output.
3. Cover positive, negative, boundary, duplicate, retry, timeout, restart, and authorization cases.
4. Pick the cheapest reliable layer: static, unit, contract, integration, E2E, smoke, accessibility, resilience, or live owner acceptance.
5. For local TTS, test stable Task/request ID, durable replay, busy 503 semantics, malformed/corrupt WAV, hash/provenance checks, reference eligibility, and storage/Upload recovery.
6. For Upload/Media, test workspace/user isolation, transition-only hook semantics, bytes/path completeness, idempotent Media creation, and retry after READY/FAILED/PROCESSING.
7. For UI, reuse the existing Playwright runner; include unavailable/busy/loading/validation and task/media visibility states.
8. Define deterministic fixtures, isolated data, cleanup, expected outcome, exact command, and evidence.
9. Separate repository tests from real GPU/AutoActor, PocketBase, timeline, and FFmpeg acceptance.
10. Record exclusions and explain residual risk.

## Output

Requirement-to-test matrix, risk ranking, automated/manual split, commands, expected results, artifacts, and coverage gaps.

Never state that an unexecuted test passed.
