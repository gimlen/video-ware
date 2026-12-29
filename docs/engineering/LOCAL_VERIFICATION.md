# Local verification — standalone Video Ware TTS

**Date:** 2026-12-29  
**Canonical repository:** `gimlen/video-ware`  
**Execution host:** owner Windows workstation  
**Policy:** repository tests are run locally by the owner; GitHub Actions is not used as the test executor.

## Sync the feature branch

From the Video Ware checkout, inspect any local changes before switching. Preserve dirty work; do not reset, clean or discard uncommitted changes.

```powershell
git status --short --branch
git fetch origin feat/autoactor-local-tts
git switch feat/autoactor-local-tts
git pull --ff-only origin feat/autoactor-local-tts
.\scripts\verify-local-tts.ps1
```

If the local feature branch does not exist yet, create a tracking branch after checking the worktree is clean:

```powershell
git switch --track -c feat/autoactor-local-tts origin/feat/autoactor-local-tts
```

## Repository verification

`scripts/verify-local-tts.ps1`:
- builds `@project/shared`;
- runs focused webapp component tests for the Video Ware-owned voice catalogue, task creation and status UI;
- runs focused worker tests for WAV inspection, local journal replay/conflict/unknown outcome, runtime preflight, speech processor retry policy, queue and Upload orchestration;
- runs webapp and worker TypeScript typechecks;
- checks formatting for the changed TTS/shared/UI/worker files;
- parses `scripts/verify-local-tts.ps1` and `scripts/provision-local-tts.ps1` with the PowerShell parser;
- runs `git diff --check`.

Pass `-FullSuite` to run the full webapp and worker Vitest suites.

The verification script does **not** run the provisioning script, download model weights, build C++ runtime, start a live llama-server, load the GPU, or synthesize speech.

## Provisioning and live acceptance

Provisioning is a separate owner action because it downloads several GB of model weights and compiles the Windows/Vulkan runtime:

```powershell
.\scripts\provision-local-tts.ps1 -DataDir "$PWD\data\local-tts"
```

After provisioning, verify Worker readiness and perform a real VoxCPM2 synthesis. Then verify Upload/full_ingest/Media, browser visibility, timeline preview, FFmpeg render, same-Task replay and offline generation.

## Report back

The verification script prints the tested repository, branch, exact HEAD, individual checks, exit status and log location. Send the complete summary and any failing test output. Redact secrets only; retain exception messages, test names, expected/actual values and stack traces.

## Verification rules

- A script or test file existing is not a passed check.
- Mark checks passed only after the owner returns output for the exact commit SHA.
- Fake engine responses do not prove Vulkan/model loading or voice quality.
- A completed Task does not prove the WAV appeared as Media.
- A valid WAV does not prove timeline preview and FFmpeg export.
- No local script commits, pushes, resets, cleans, merges, provisions or changes `main`.