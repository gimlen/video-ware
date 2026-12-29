---
name: video-ware-architecture-review
description: Review a Video Ware change for data ownership, service boundaries, failure semantics, retries, licensing, and operational consequences.
---

# Video Ware architecture review

1. Read the project profile, relevant ADRs, task/spec, and the actual source paths.
2. Draw the existing data path and identify the canonical owner for Tasks, Uploads, Media, storage, timeline, and render state.
3. Trace API, PocketBase hooks, queue/processor, storage, and UI boundaries touched by the change.
4. Identify trust boundaries, user/workspace ownership checks, concurrency, retries, partial writes, timeouts, and recovery.
5. Check license and repository separation for external integrations.
6. Compare the smallest alternatives; invoke the research gate for unfamiliar or material design choices.
7. Separate verified code behavior from inferred runtime behavior and unknown deployment facts.
8. Recommend focused changes and tests; do not invent a parallel subsystem when an existing canonical flow is available.

## Output

- Scope and source paths
- Data-flow / ownership summary
- Findings by severity with file/line evidence
- Alternatives and trade-offs
- Required tests and residual risks
- ADR/documentation changes needed

Do not claim a live system was inspected unless it was actually accessible.
