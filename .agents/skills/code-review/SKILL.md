---
name: video-ware-code-review
description: Review a Video Ware implementation diff for correctness, data integrity, security, retry safety, maintainability, and regression risk.
---

# Video Ware code review

1. Confirm repository, branch, base SHA, HEAD, and exact diff. Inspect the callers/callees of changed code.
2. Prioritize correctness defects, data loss/corruption, cross-user access, auth/secret exposure, unsafe retry behavior, path traversal, and concurrency.
3. Check all error paths and partial-write states, not only the happy path.
4. Verify schemas, migrations, task/queue registration, processor lifecycle, and PocketBase hooks when applicable.
5. Check WAV parsing, size bounds, content type, request IDs, profile IDs, hashes, and actual bytes for TTS changes.
6. Check tests assert outcomes and negative cases; an authored test is not a passed test.
7. Check docs and the project profile/ADR for stale contracts and duplicated mutable facts.
8. Report only findings supported by the diff/source. Do not invent findings or use a severity quota.

## Output

- Findings ordered by severity with path and line references
- Reproduction or failure scenario
- Why the issue matters
- Focused remediation
- Review scope and checks not executed

Do not describe the implementer's self-review as independent review.
