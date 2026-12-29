# Engineering playbook adoption

**Source:** uploaded `New-main(3).zip`  
**SHA-256:** `3ace52a8e53087955d19ca4ce8bf853ec98989965de31aa849c7dce143d45335`  
**Snapshot reviewed:** 2026-12-29  
**Target:** `gimlen/video-ware`, feature branch `feat/autoactor-local-tts`

## Purpose

Adopt the useful, technology-neutral engineering controls from the source playbook without replacing Video Ware's own architecture, contributor guidance, development commands, test tools, or accepted decisions. The archive is a reference snapshot, not an executable agent runtime and not proof that its skills automatically load in a given client.

## Adoption map

| Source playbook area | Video Ware destination | Adaptation |
|---|---|---|
| Universal principles, project intake, ADRs | `AI_DEVELOPMENT_RULES.md`, `PROJECT_PROFILE.md`, ADRs | Evidence labels, reconnaissance, explicit acceptance, source-of-truth ownership |
| Task lifecycle and agent roles | `AI_DEVELOPMENT_RULES.md` | Deterministic script / agent / hybrid selection; autonomy and approval levels |
| Parallel development and Git | `AGENTS.md`, `AI_DEVELOPMENT_RULES.md` | One writer per path, explicit branch/base/ownership, integrated-state verification |
| Risk-based testing | `AI_DEVELOPMENT_RULES.md`, verification template | Video Ware-specific static, unit, contract, integration, E2E, resilience, and live acceptance layers |
| Web UI and Playwright | `AI_DEVELOPMENT_RULES.md` | Reuse existing runner; inspect console/network, responsive, keyboard and accessibility behavior |
| Security and trust | `AGENTS.md`, `AI_DEVELOPMENT_RULES.md`, TTS operations docs | Prompt-injection boundary, least privilege, secret handling, local network exposure |
| Review/release and operations | `AI_DEVELOPMENT_RULES.md`, verification report | Explicit not-run/blocked states, runbooks, rollback/recovery, report provenance |
| Tool compatibility / ChatGPT Free baseline | `AI_DEVELOPMENT_RULES.md` | Do not assume local execution, paid APIs, Skills auto-loading, MCP or premium integrations |
| Agent evaluation and maintenance | `AGENT_EVALUATION.md` | Small manual regression set for project-specific agent failures |
| Reusable scripts and automation | `AI_DEVELOPMENT_RULES.md` | Reuse package scripts; promote repeated operations to maintained, tested scripts |
| Portable skills | `.agents/skills/` | Five targeted, manually loadable review/research procedures |

## Deliberately not copied

- The source's universal tool catalog, free-tool vendor catalog, and integration recipes. Their availability, pricing, licenses, and plan claims can become stale; Video Ware should add only tools justified by an observed need and re-verify current facts.
- The browser-chat automation-loop material. It is not part of Video Ware's product workflow and would create an unrelated automation scope.
- Optional example CI, SAST, container-scanning, docs-lint, and Playwright configuration. The project already has native CI/package scripts and a Playwright setup; importing a second runner or unreviewed GitHub Actions configuration would add unnecessary maintenance.
- Generic templates and roles that have no current owner/use. Only the checkpoint and verification templates are retained for actual multi-session engineering work.
- Universal architecture or technology prescriptions. The project profile and accepted ADRs remain authoritative for Video Ware-specific decisions.

## Authority and maintenance

1. `AGENTS.md` is the concise repository entrypoint.
2. `AI_DEVELOPMENT_RULES.md` is the canonical detailed procedure.
3. `PROJECT_PROFILE.md`, accepted ADRs, and subsystem docs are canonical for project facts and decisions.
4. The on-demand skills are optional procedures, not independent policy sources.
5. This adoption map explains provenance and scope; it must not duplicate mutable runtime facts.

When the playbook is updated, compare the new source snapshot with this map and apply only changes that improve an observed project need. Record the new archive/release identifier and digest. Do not silently replace project rules with an upstream snapshot.