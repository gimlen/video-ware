[CmdletBinding()]
param(
    [switch]$FullSuite
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$reportPath = Join-Path ([System.IO.Path]::GetTempPath()) "VideoWare-local-tts-$stamp-$([guid]::NewGuid().ToString('N').Substring(0,8)).log"
$results = [System.Collections.Generic.List[object]]::new()
$allPassed = $true
$blocked = $false

function Write-ReportLine {
    param([string]$Line)
    Add-Content -LiteralPath $reportPath -Value $Line -Encoding UTF8
    Write-Host $Line
}

function Invoke-Check {
    param(
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][scriptblock]$Action
    )

    Write-ReportLine ''
    Write-ReportLine "=== $Name ==="
    $global:LASTEXITCODE = 0
    try {
        $output = @(& $Action 2>&1)
        $exitCode = 0
        if ($null -ne $global:LASTEXITCODE) {
            $exitCode = [int]$global:LASTEXITCODE
        }
        foreach ($item in $output) {
            $line = [string]$item
            Add-Content -LiteralPath $reportPath -Value $line -Encoding UTF8
            Write-Host $line
        }
        if ($exitCode -ne 0) {
            throw "Process exited with code $exitCode"
        }
        $results.Add([pscustomobject]@{
            Name = $Name
            Status = 'PASS'
            Detail = "exit $exitCode"
        })
        Write-ReportLine 'RESULT: PASS'
        return $true
    }
    catch {
        $results.Add([pscustomobject]@{
            Name = $Name
            Status = 'FAIL'
            Detail = $_.Exception.Message
        })
        Write-ReportLine ("RESULT: FAIL - " + $_.Exception.Message)
        return $false
    }
}

try {
    Set-Content -LiteralPath $reportPath -Value "Video Ware standalone local TTS verification - $(Get-Date -Format o)" -Encoding UTF8

    $branch = (& git branch --show-current).Trim()
    if ($LASTEXITCODE -ne 0) {
        throw 'Cannot read the current Git branch.'
    }
    if ([string]::IsNullOrWhiteSpace($branch)) {
        throw 'The checkout is in detached HEAD state. Run the verification from the intended working branch.'
    }

    $head = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0) {
        throw 'Cannot read the current commit.'
    }

    Write-ReportLine "Repository: $repoRoot"
    Write-ReportLine "Branch: $branch"
    Write-ReportLine "HEAD: $head"
    $dirty = @(& git status --short 2>&1)
    if ($dirty.Count -gt 0) {
        Write-ReportLine 'Working tree: has local changes (left untouched)'
        $dirty | ForEach-Object { Write-ReportLine ([string]$_) }
    }
    else {
        Write-ReportLine 'Working tree: clean'
    }

    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) {
        throw 'node.exe was not found on PATH.'
    }
    $script:NodeExe = $node.Source
    $nodeVersion = (& $script:NodeExe --version).Trim()
    if ($LASTEXITCODE -ne 0) {
        throw 'The selected Node.js runtime cannot be started.'
    }
    $nodeMajor = [int](($nodeVersion.TrimStart('v')).Split('.')[0])
    if ($nodeMajor -lt 22) {
        throw "Node.js 22 or newer is required; found $nodeVersion."
    }

    $yarn = Get-Command yarn -ErrorAction SilentlyContinue
    if (-not $yarn) {
        throw 'yarn was not found on PATH. Enable Corepack or activate Yarn 4.12.0 first.'
    }
    $script:YarnExe = $yarn.Source
    $yarnVersion = (& $script:YarnExe --version).Trim()
    if ($LASTEXITCODE -ne 0 -or $yarnVersion -ne '4.12.0') {
        throw "Yarn 4.12.0 is required; found '$yarnVersion'."
    }

    Write-ReportLine "Node.js: $nodeVersion"
    Write-ReportLine "Yarn: $yarnVersion"

    $allPassed = (Invoke-Check -Name 'Standalone runtime dependency guard' -Action {
        $forbidden = 'AUTOACTOR_TTS_|autoactor\.tts\.v1|autoactor-tts'
        $matches = @(& git grep -n -I -E $forbidden -- worker/src webapp/src shared/src scripts/provision-local-tts.ps1 2>&1)
        if ($LASTEXITCODE -eq 0) {
            $matches | ForEach-Object { Write-Output ([string]$_) }
            throw 'Standalone runtime code still contains an AutoActor dependency marker.'
        }
        if ($LASTEXITCODE -gt 1) {
            throw "git grep failed with exit code $LASTEXITCODE."
        }
        # git grep uses exit code 1 for the expected "no matches" result.
        $global:LASTEXITCODE = 0
        Write-Output 'PASS: no AutoActor runtime dependency markers under worker/webapp/shared/scripts.'
    }) -and $allPassed

    $allPassed = (Invoke-Check -Name 'Provisioning network-bootstrap guard' -Action {
        $provisionScriptPath = Join-Path $repoRoot 'scripts/provision-local-tts.ps1'
        $provisionScript = Get-Content -LiteralPath $provisionScriptPath -Raw
        if ($provisionScript -notmatch '\[switch\]\$AllowNetworkBootstrap') {
            throw 'Provisioner does not declare the explicit -AllowNetworkBootstrap switch.'
        }
        $networkGuardCount = [regex]::Matches(
            $provisionScript,
            'if\s*\(\s*-not\s+\$AllowNetwork\s*\)'
        ).Count
        if ($networkGuardCount -lt 2) {
            throw 'Provisioner does not guard both pinned source and model downloads behind explicit network permission.'
        }
        if ($provisionScript -notmatch 'https://github\.com/ggml-org/llama\.cpp\.git') {
            throw 'Pinned llama.cpp bootstrap URL is missing.'
        }
        if ($provisionScript -notmatch 'https://huggingface\.co/') {
            throw 'Pinned model bootstrap URL is missing.'
        }
        Write-Output 'PASS: missing source/model assets cannot trigger network bootstrap without -AllowNetworkBootstrap.'
    }) -and $allPassed
    $allPassed = (Invoke-Check -Name 'Managed runtime offline guard' -Action {
        $runtimeScriptPath = Join-Path $repoRoot 'worker/src/local-tts/local-tts.runtime.ts'
        $runtimeScript = Get-Content -LiteralPath $runtimeScriptPath -Raw
        if ($runtimeScript -notmatch "'--offline'") {
            throw 'Worker runtime does not force llama-server into offline mode.'
        }
        Write-Output 'PASS: managed llama-server is launched with --offline.'
    }) -and $allPassed
    Write-ReportLine 'Provisioning build and model download: NOT EXECUTED by this verification script'
    Write-ReportLine 'Managed llama-server / live VoxCPM2 synthesis: NOT STARTED'
    Write-ReportLine 'No Git remote or second project is required by this verification script.'
    Write-ReportLine 'PocketBase, Redis and external services: NOT REQUIRED'

    $workspaceStatePath = Join-Path $repoRoot 'node_modules/.yarn-state.yml'
    if (Test-Path -LiteralPath $workspaceStatePath -PathType Leaf) {
    $allPassed = (Invoke-Check -Name 'Build shared workspace contracts' -Action {
        & $script:YarnExe workspace '@project/shared' build
    }) -and $allPassed

    $allPassed = (Invoke-Check -Name 'Focused shared TaskMutator full-ingest fallback test' -Action {
        & $script:YarnExe workspace '@project/shared' test 'src/mutators/__tests__/task-provider.test.ts'
    }) -and $allPassed

    $webappTests = @(
        'src/app/api-next/local-tts/references/route.test.ts',
        'src/components/media/generate-voiceover-dialog.test.tsx',
        'src/components/task/task-details-generated-audio.test.tsx',
        'src/components/task/task-format.spec.ts',
        'src/components/task/task-type-filter.spec.ts'
    )
    $workerTests = @(
        'src/local-tts/local-tts.engine.spec.ts',
        'src/local-tts/local-tts.runtime.spec.ts',
        'src/local-tts/local-tts-speech.processor.spec.ts',
        'src/tasks/audio-generation-orchestrator.service.spec.ts',
        'src/config/__tests__/local-tts-config.spec.ts',
        'src/queue/queue.service.speech.spec.ts'
    )

    if ($FullSuite) {
        $allPassed = (Invoke-Check -Name 'Full webapp Vitest suite' -Action {
            & $script:YarnExe workspace '@project/webapp' test
        }) -and $allPassed
        $allPassed = (Invoke-Check -Name 'Full worker Vitest suite' -Action {
            & $script:YarnExe workspace '@project/worker' test
        }) -and $allPassed
    }
    else {
        $allPassed = (Invoke-Check -Name 'Focused webapp voiceover component and helper tests' -Action {
            & $script:YarnExe workspace '@project/webapp' test @webappTests
        }) -and $allPassed
        $allPassed = (Invoke-Check -Name 'Focused worker local engine, processor, queue and Upload tests' -Action {
            & $script:YarnExe workspace '@project/worker' test @workerTests
        }) -and $allPassed
    }

    $allPassed = (Invoke-Check -Name 'Webapp TypeScript typecheck' -Action {
        & $script:YarnExe workspace '@project/webapp' typecheck
    }) -and $allPassed

    $allPassed = (Invoke-Check -Name 'Worker TypeScript typecheck' -Action {
        & $script:YarnExe workspace '@project/worker' typecheck
    }) -and $allPassed

    $formatPaths = @(
        'webapp/src/components/media/generate-voiceover-dialog.tsx',
        'shared/src/index.ts',
        'shared/src/enums.ts',
        'shared/src/types/metadata.ts',
        'shared/src/schema/task.ts',
        'shared/src/local-tts/voice-presets.ts',
        'shared/src/mutators/task.ts',
        'shared/src/mutators/__tests__/task-provider.test.ts',
        'worker/src/config/configuration.ts',
        'worker/src/config/validation.schema.ts',
        'webapp/src/app/api-next/local-tts/voices/route.ts',
        'webapp/src/app/api-next/local-tts/references/route.ts',
        'webapp/src/app/api-next/local-tts/references/route.test.ts',
        'webapp/src/components/media/generate-voiceover-dialog.test.tsx',
        'webapp/src/components/task/task-details.tsx',
        'webapp/src/components/task/task-details-generated-audio.test.tsx',
        'webapp/src/components/task/task-format.ts',
        'webapp/src/components/task/task-format.spec.ts',
        'webapp/src/components/task/task-type-filter.tsx',
        'webapp/src/components/task/task-type-filter.spec.ts',
        'worker/src/local-tts/local-tts.errors.ts',
        'worker/src/local-tts/local-tts.runtime.ts',
        'worker/src/local-tts/local-tts.runtime.spec.ts',
        'worker/src/local-tts/local-tts.engine.ts',
        'worker/src/local-tts/local-tts.engine.spec.ts',
        'worker/src/local-tts/local-tts-speech.processor.ts',
        'worker/src/local-tts/local-tts-speech.processor.spec.ts',
        'worker/src/tasks/audio-generation-orchestrator.service.ts',
        'worker/src/tasks/audio-generation-orchestrator.service.spec.ts'
    )
    $allPassed = (Invoke-Check -Name 'Prettier check for TTS integration files' -Action {
        & $script:YarnExe prettier --check @formatPaths
    }) -and $allPassed
    }
    else {
        $blocked = $true
        $detail = 'Yarn workspace dependencies are not installed. Run yarn install --immutable from the repository root, then rerun this verifier.'
        $results.Add([pscustomobject]@{
            Name = 'Workspace dependency installation'
            Status = 'BLOCKED'
            Detail = $detail
        })
        Write-ReportLine ''
        Write-ReportLine '=== Workspace dependency installation ==='
        Write-ReportLine "RESULT: BLOCKED - $detail"
    }

    $allPassed = (Invoke-Check -Name 'PowerShell parser checks for verification and provisioning scripts' -Action {
        $scriptPaths = @(
            (Join-Path $repoRoot 'scripts/verify-local-tts.ps1'),
            (Join-Path $repoRoot 'scripts/provision-local-tts.ps1')
        )
        foreach ($scriptPath in $scriptPaths) {
            $tokens = $null
            $parseErrors = $null
            [System.Management.Automation.Language.Parser]::ParseFile(
                $scriptPath,
                [ref]$tokens,
                [ref]$parseErrors
            ) | Out-Null
            if ($parseErrors.Count -gt 0) {
                $parseErrors | ForEach-Object { Write-Output $_ }
                throw "PowerShell parser validation failed for '$scriptPath'."
            }
            Write-Output ("PASS: " + [IO.Path]::GetFileName($scriptPath))
        }
    }) -and $allPassed

    $allPassed = (Invoke-Check -Name 'Git whitespace validation' -Action {
        & git diff --check
    }) -and $allPassed
}
catch {
    $allPassed = $false
    Write-ReportLine ("FATAL: " + $_.Exception.Message)
}
finally {
    Write-ReportLine ''
    Write-ReportLine '=== SUMMARY ==='
    $results | ForEach-Object {
        Write-ReportLine ("{0}: {1} - {2}" -f $_.Status, $_.Name, $_.Detail)
    }
    $overall = if (-not $allPassed) { 'FAIL' } elseif ($blocked) { 'BLOCKED' } else { 'PASS' }
    Write-ReportLine ("OVERALL: " + $overall)
    Write-ReportLine "REPORT: $reportPath"
    Pop-Location
}

if (-not $allPassed) {
    exit 1
}
if ($blocked) {
    exit 2
}
exit 0
