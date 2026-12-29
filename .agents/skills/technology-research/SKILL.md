---
name: video-ware-technology-research
description: Research unfamiliar Video Ware subsystems, external APIs, dependencies, and architecture patterns before material implementation changes.
---

# Video Ware technology research

1. Read `docs/engineering/AI_DEVELOPMENT_RULES.md` and the relevant project profile/ADR.
2. Inspect current source, dependencies, tests, lockfiles, scripts, and version constraints first.
3. Check prior decisions and research; refresh evidence instead of repeating it blindly.
4. Compare credible candidates and the existing approach using functionality, correctness, security, reliability, compatibility, license, maintenance, cost, and operational burden.
5. Prefer primary repositories, official docs, standards, and implementation/tests for critical behavior.
6. Pin versions/commits for version-sensitive claims. Record date checked and unknowns.
7. Recommend adopt, adapt, extend, or build, and state why alternatives were rejected.
8. Add a research note and ADR when the choice is durable or expensive to reverse.
9. Do not add a dependency, paid service, external data recipient, or permission scope without owner authorization where required.

## Output

Scope and constraints; candidates/evidence; comparison; recommendation; rejected alternatives; licensing/security/maintenance/cost; integration plan; tests; references.

Never fabricate benchmarks, adoption, maintenance signals, licenses, or API behavior.
