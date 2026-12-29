# Agent instructions — Video Ware

## Repository safety

- The canonical development repository is `gimlen/video-ware`. The upstream `make-ware/video-ware` is reference-only; do not modify it. Do not use personal forks as a working base unless the owner explicitly directs it.
- The active AutoActor integration branch is `feat/autoactor-local-tts`. Keep `main` unchanged. Do not merge PR #1, change the default branch, deploy, or close the integration branch without explicit owner authorization.
- Never force-push, reset, clean, rewrite shared history, or overwrite owner data. Preserve existing local/runtime data and unknown artifacts.
- Keep secrets out of source, logs, browser bundles, fixtures, PR text, and generated artifacts. Never expose the AutoActor bearer token to the webapp client.
- Prefer local/free execution. Do not silently add paid/cloud dependencies or send project media to third-party services.

## Required reconnaissance

Before a non-trivial change, inspect `README.md`, `docs/DEVELOPMENT.md`, this file, `docs/engineering/AI_DEVELOPMENT_RULES.md`, `docs/engineering/PLAYBOOK_ADOPTION.md`, `docs/engineering/PROJECT_PROFILE.md`, the relevant spec/plan, and the actual code paths being modified. Trace task, storage, upload, ingest, media, timeline, and render ownership before changing a pipeline.

Label material findings as **VERIFIED**, **INFERRED**, **UNKNOWN**, or **DECISION REQUIRED**. Do not turn assumptions, comments, planned tests, empty CI output, or earlier conversation summaries into verified facts. For a new capability, unfamiliar subsystem, or protocol/security change, research the current project and relevant versioned external documentation before coding; record consequential design choices.

Portable procedures live under `.agents/skills/`. Load a relevant `SKILL.md` explicitly when needed; do not assume the current client automatically discovers or executes repository skills. Use `docs/engineering/AGENT_EVALUATION.md` for the project's manual agent-behavior regression scenarios.

A GitHub connection does not imply access to the owner's local shell, browser session, PocketBase, Redis, storage, GPU, or AutoActor runtime. Separate repository/CI evidence from owner-workstation execution and live acceptance.

## Architecture boundaries

- Preserve Video Ware's existing product architecture: Next.js webapp, PocketBase records/hooks, shared schemas/mutators, NestJS worker, BullMQ/Redis, storage backends, Media model, timeline editor, and existing FFmpeg render path.
- PocketBase Task/Upload/Media records and the existing queue/storage/timeline flow remain authoritative. Do not create a parallel task store, media catalog, storage layout, or timeline.
- AutoActor is a separate proprietary local runtime. Integrate it only through the versioned `autoactor.tts.v1` HTTP contract. Do not copy AutoActor source into this AGPL-3.0-only repository or combine the projects' source trees.
- The AutoActor token is server-side configuration only. The worker calls AutoActor; the browser reaches only the authenticated Next.js voice-catalog proxy.
- Use the stable Video Ware Task ID as the AutoActor request ID on every retry. Never regenerate under a new ID when the outcome of an earlier request is unknown.
- TTS HTTP API instances that share the same AutoActor output/journal directory are serialized by an OS-managed lock. This does not yet coordinate legacy UI/project generation entry points in separate processes; follow the current operational document and do not assume a broader lock guarantee.
- Generated narration is ordinary audio Media. The current feature does not insert clips onto the timeline automatically, provide word-level alignment, or generate captions.

## Change and review discipline

- Keep diffs focused. Do not refactor adjacent systems merely because they are nearby.
- Keep one writer per file/path during parallel work. Serialize changes to shared schemas, package exports, queue registration, root configuration, and generated files; verify the integrated state after all changes.
- Add tests from failure modes and acceptance criteria. A test file existing is not evidence that it passed. A single component test is not end-to-end pipeline proof.
- Review the final diff against the target branch and re-check the exact commit SHA that was tested. Do not claim build, lint, test, UI, local-storage, network, or GPU verification unless the corresponding command or run was actually executed and its result observed.
- Never use mutating lint/format commands as read-only checks. Prefer `format:check`, explicit ESLint checks, typecheck, unit/contract tests, and then broader integration checks.

## Verification commands

From the repository root, first install the declared Yarn 4.12.0 workspace dependencies and complete project setup as documented in `docs/DEVELOPMENT.md`. Relevant commands include:

```bash
yarn workspace @project/shared build
yarn workspace @project/worker typecheck
yarn workspace @project/worker test
yarn workspace @project/worker build
yarn typecheck
yarn test
```

The root `yarn precommit` is a broad, potentially mutating workflow; inspect its script before running it. Run the smallest relevant checks first. AutoActor live synthesis, browser interaction, PocketBase ingest, timeline preview, and FFmpeg export require the configured owner workstation/runtime and must be reported separately from repository tests.

## Task lifecycle and reporting

1. Reconnaissance: identify target branch/HEAD, ownership, relevant code, data flow, existing tests, and risks before editing.
2. Research/decision: compare the simplest viable options; document decisions that affect subsystem boundaries, licensing, data ownership, retries, or security.
3. Plan: define observable acceptance criteria and failure cases.
4. Implement: make narrow changes and add focused tests with the behavior.
5. Verify: execute checks where access permits; inspect the final diff and exact SHA.
6. Report: list changed paths, exact checks and observed outcomes, remaining gaps, and work not performed.

Every non-trivial development report must include the session number and MVP progress counter (accepted/verified versus remaining/in-progress), plus exact HEAD/PR and owner actions required. Use **Observed / Inferred / Unknown / Decision required** when evidence is incomplete. Do not claim independent review when the same agent performed both implementation and review. Require explicit owner approval for destructive actions, production/deployment changes, permissions, paid services, merging, or branch changes.
