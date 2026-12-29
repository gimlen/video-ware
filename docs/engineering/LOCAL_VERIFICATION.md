# Local verification — AutoActor / Video Ware

**Date:** 2026-12-29  
**Canonical repositories:** `gimlen/AutoActor`, `gimlen/video-ware`  
**Execution host:** owner Windows workstation  
**Policy:** repository tests are run locally by the owner. GitHub Actions is not used as the test executor for this integration.

## 1. Synchronize the feature branches

Before switching branches, inspect each checkout with `git status --short --branch`. Preserve any local work; do not reset, clean, or discard uncommitted changes.

In the AutoActor checkout:

```powershell
git switch feat/local-tts-http-api
git pull --ff-only origin feat/local-tts-http-api
.\scripts\verify-local-tts.ps1
```

In the Video Ware checkout:

```powershell
git switch feat/autoactor-local-tts
git pull --ff-only origin feat/autoactor-local-tts
.\scripts\verify-local-tts.ps1
```

Each script verifies the repository origin and expected feature branch before starting tests. A mismatch stops the run without modifying the checkout.

## 2. What the scripts execute

### AutoActor

`scripts/verify-local-tts.ps1` runs:

- `tests/test_tts_api.py` and `tests/test_runtime_file_lock.py`;
- `node --check` for the packaged browser JavaScript modules;
- existing Node draft-editor and QA report tests;
- PowerShell parser checks and `git diff --check`.

It does not start a server, invoke VoxCPM2, load model files, make a real synthesis request, or access the configured TTS output directory.

For the broader existing AutoActor Windows acceptance, run `.scriptsacceptance-windows.ps1`. That adds the full Python suite, wheel/packaging checks, owner-project diagnostics and static UI checks. It still does not start the live VoxCPM2 step unless `-RunLiveStep3` is explicitly supplied.

### Video Ware

`scripts/verify-local-tts.ps1` builds the shared workspace and runs focused Vitest coverage for:

- voiceover dialog catalogue loading, busy-state handling, payload creation and task-status presentation;
- Task Details navigation to generated Media with Upload/workspace matching;
- task format/filter helpers;
- AutoActor HTTP client, retry classification, speech processor, queue routing and Upload orchestration.

It then runs webapp and worker TypeScript typechecks and Prettier checks for the integration files. PocketBase, Redis, the AutoActor service and GPU synthesis are not required.

Pass `-FullSuite` to run the full webapp and worker Vitest suites instead of only the focused test files.

## 3. Report back

Each script prints the tested repository, branch, exact HEAD, individual check results and the path of a log in the Windows temporary directory.

Send the complete summary and any failing test output. Redact bearer tokens or secret values if any appear; do not redact exception messages, test names, expected/actual values, or stack traces needed to diagnose failures.

## 4. Verification rules

- A script being present is not a test result.
- Mark tests passed only after the owner returns the output for the exact commit SHA.
- Unit tests use fake synthesis responses and do not prove GPU/model loading.
- Live acceptance remains separate: real AutoActor health/catalog, one VoxCPM2 synthesis, verified WAV/provenance, PocketBase Upload/full-ingest, Media visibility, timeline preview and FFmpeg render.
- No local script commits, pushes, resets, cleans, merges, or changes `main`.
