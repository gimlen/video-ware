[CmdletBinding()]
param(
    [switch]$AllowNetworkBootstrap,
    [string]$CMakePath,
    [string]$DataDir = $(if ($env:LOCAL_TTS_DATA_DIR) { $env:LOCAL_TTS_DATA_DIR } elseif ($env:WORKER_DATA_DIR) { Join-Path $env:WORKER_DATA_DIR 'local-tts' } else { Join-Path $PSScriptRoot '..\data\local-tts' }),
    [ValidateRange(1, 64)][int]$BuildJobs = [Math]::Max(1, [Environment]::ProcessorCount - 1)
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$script:EngineVersion = 'v1.2.0'
$script:EngineCommit = '7b923e60af99239b876f33c192b736623ab573cf'
$script:ModelRevision = '7ea3060b0878d56dc14325b24daadd18de7a943c'
$script:ModelRepo = 'ggml-org/VoxCPM2-GGUF'
$script:ModelName = 'VoxCPM2-BF16.gguf'
$script:ModelSha256 = '64443012f0818a4397af4834d0203414103f97b2f8d3508f34a77f750d796eb8'
$script:MmprojName = 'mmproj-VoxCPM2-BF16.gguf'
$script:MmprojSha256 = '2d0be367461d11e12a8544487491936a8f1d61d70d5313bb25dd50a4693be2ee'
$script:BuildLog = $null

function Write-Step {
    param([Parameter(Mandatory)][string]$Message)
    Write-Host "`n==> $Message" -ForegroundColor Cyan
}

function Invoke-Native {
    param(
        [Parameter(Mandatory)][string]$Executable,
        [Parameter(Mandatory)][string[]]$Arguments,
        [Parameter(Mandatory)][string]$Label
    )
    Write-Host "[$Label] $Executable $($Arguments -join ' ')"
    $output = @(& $Executable @Arguments 2>&1)
    $exitCode = $LASTEXITCODE
    foreach ($line in $output) {
        $text = [string]$line
        Write-Host $text
        if ($script:BuildLog) { Add-Content -LiteralPath $script:BuildLog -Value $text -Encoding UTF8 }
    }
    if ($exitCode -ne 0) {
        throw "$Label failed with exit code $exitCode. See the output above and build log '$script:BuildLog'."
    }
}

function Get-Sha256 {
    param([Parameter(Mandatory)][string]$Path)
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Get-RuntimeFileHashes {
    param([Parameter(Mandatory)][string]$RuntimePath)
    $hashes = [ordered]@{}
    $manifestPath = Join-Path $RuntimePath 'runtime.manifest.json'
    $files = Get-ChildItem -LiteralPath $RuntimePath -File -Recurse |
        Where-Object { $_.FullName -ne $manifestPath } |
        Sort-Object -Property FullName
    foreach ($file in $files) {
        $relative = $file.FullName.Substring($RuntimePath.Length + 1).Replace('\', '/')
        if (
            [string]::IsNullOrWhiteSpace($relative) -or
            $relative.StartsWith('/') -or
            @($relative.Split('/') | Where-Object { $_ -eq '' -or $_ -eq '.' -or $_ -eq '..' }).Count -gt 0
        ) {
            throw "Runtime file path '$relative' is invalid."
        }
        $hashes[$relative] = Get-Sha256 -Path $file.FullName
    }
    return $hashes
}

function Assert-RequiredCommand {
    param([Parameter(Mandatory)][string]$Name)
    $command = Get-Command $Name -ErrorAction SilentlyContinue
    if (-not $command) { throw "Required build tool '$Name' was not found on PATH." }
    return $command.Source
}

function Resolve-CMake {
    param(
        [string]$ExplicitPath,
        [Parameter(Mandatory)][string]$VisualStudioPath
    )

    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        if (Test-Path -LiteralPath $ExplicitPath -PathType Leaf) {
            return [IO.Path]::GetFullPath($ExplicitPath)
        }
        $explicitCommand = Get-Command $ExplicitPath -ErrorAction SilentlyContinue
        if ($explicitCommand) {
            return $explicitCommand.Source
        }
        throw "The requested CMake executable '$ExplicitPath' was not found. Pass -CMakePath with a valid cmake.exe path."
    }

    $pathCommand = Get-Command cmake -ErrorAction SilentlyContinue
    if ($pathCommand) {
        return $pathCommand.Source
    }

    $candidates = @(
        (Join-Path $VisualStudioPath 'Common7\\IDE\\CommonExtensions\\Microsoft\\CMake\\CMake\\bin\\cmake.exe')
    )
    if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
        $candidates += Join-Path $env:ProgramFiles 'CMake\\bin\\cmake.exe'
    }
    if (-not [string]::IsNullOrWhiteSpace(${env:ProgramFiles(x86)})) {
        $candidates += Join-Path ${env:ProgramFiles(x86)} 'CMake\\bin\\cmake.exe'
    }

    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            Write-Host "Using CMake discovered at: $candidate"
            return $candidate
        }
    }

    throw 'CMake was not found on PATH or in the selected Visual Studio installation. Install CMake, or pass -CMakePath with the full path to cmake.exe.'
}

function Assert-VulkanSdk {
    $sdk = $env:VULKAN_SDK
    if ([string]::IsNullOrWhiteSpace($sdk)) {
        throw 'VULKAN_SDK is not set. Install the Vulkan SDK, open a new PowerShell session, then rerun this script.'
    }
    $sdk = [IO.Path]::GetFullPath($sdk)
    $required = @(
        (Join-Path $sdk 'Include\vulkan\vulkan.h'),
        (Join-Path $sdk 'Lib\vulkan-1.lib'),
        (Join-Path $sdk 'Bin\glslc.exe')
    )
    foreach ($file in $required) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            throw "The Vulkan SDK is incomplete. Required file not found: $file"
        }
    }
    $env:PATH = (Join-Path $sdk 'Bin') + [IO.Path]::PathSeparator + $env:PATH
    return $sdk
}

function Assert-VisualStudio2022 {
    $installer = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) {
        throw 'Visual Studio 2022 Build Tools were not found. Install the C++ Desktop development workload and rerun provisioning.'
    }
    $installation = (& $installer -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null | Select-Object -First 1)
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace([string]$installation)) {
        throw 'Visual Studio 2022 with the MSVC x64 C++ toolchain was not found. Install Desktop development with C++.'
    }
    return ([string]$installation).Trim()
}

function Ensure-PinnedSource {
    param(
        [Parameter(Mandatory)][string]$SourceRoot,
        [Parameter(Mandatory)][string]$GitExe,
        [Parameter(Mandatory)][bool]$AllowNetwork
    )
    $sourcePath = Join-Path $SourceRoot 'llama.cpp'
    if (Test-Path -LiteralPath $sourcePath) {
        $commit = (& $GitExe -C $sourcePath rev-parse HEAD 2>&1 | Select-Object -First 1)
        if ($LASTEXITCODE -ne 0 -or ([string]$commit).Trim() -ne $script:EngineCommit) {
            throw "Existing engine source at '$sourcePath' is not the pinned commit $script:EngineCommit. It was left untouched."
        }
        $status = @(& $GitExe -C $sourcePath status --porcelain 2>&1)
        if ($LASTEXITCODE -ne 0 -or $status.Count -gt 0) {
            throw "Pinned llama.cpp source at '$sourcePath' contains local modifications or untracked files. It was left untouched."
        }
        Write-Host "Using existing clean pinned source: $sourcePath"
        return $sourcePath
    }
    $stagingPath = Join-Path $SourceRoot '.llama.cpp-clone-staging'
    if (Test-Path -LiteralPath $stagingPath) {
        throw "A previous source clone staging directory exists at '$stagingPath'. Inspect it before retrying; it was not deleted or overwritten."
    }
    if (-not $AllowNetwork) {
        throw 'Pinned llama.cpp source is not present. Refusing network access by default. Run this provisioning script again with -AllowNetworkBootstrap for the one-time source bootstrap.'
    }
    New-Item -ItemType Directory -Path $SourceRoot -Force | Out-Null
    Invoke-Native -Executable $GitExe -Arguments @('clone', '--depth', '1', '--branch', $script:EngineVersion, 'https://github.com/ggml-org/llama.cpp.git', $stagingPath) -Label 'Clone pinned llama.cpp source'
    $commit = (& $GitExe -C $stagingPath rev-parse HEAD 2>&1 | Select-Object -First 1)
    if ($LASTEXITCODE -ne 0 -or ([string]$commit).Trim() -ne $script:EngineCommit) {
        throw "The llama.cpp v1.2.0 tag resolved to an unexpected commit: '$commit'. Expected $script:EngineCommit. Staging data was preserved."
    }
    Move-Item -LiteralPath $stagingPath -Destination $sourcePath
    return $sourcePath
}

function Ensure-ModelFile {
    param(
        [Parameter(Mandatory)][string]$ModelsDir,
        [Parameter(Mandatory)][string]$FileName,
        [Parameter(Mandatory)][string]$ExpectedSha256,
        [Parameter(Mandatory)][bool]$AllowNetwork
    )
    $destination = Join-Path $ModelsDir $FileName
    if (Test-Path -LiteralPath $destination) {
        $existingHash = Get-Sha256 -Path $destination
        if ($existingHash -ne $ExpectedSha256) {
            throw "Existing model file '$destination' has SHA-256 $existingHash, expected $ExpectedSha256. The file was not overwritten."
        }
        Write-Host "Verified existing model: $FileName"
        return $destination
    }
    if (-not $AllowNetwork) {
        throw "Pinned model asset '$FileName' is missing. Refusing network access by default. Run this provisioning script again with -AllowNetworkBootstrap for the one-time model bootstrap."
    }
    $partial = "$destination.download-partial"
    if (Test-Path -LiteralPath $partial) {
        throw "A partial download already exists at '$partial'. Inspect it before retrying; it was not overwritten."
    }
    $url = "https://huggingface.co/$script:ModelRepo/resolve/$script:ModelRevision/$FileName`?download=true"
    Write-Host "Downloading pinned model asset: $FileName"
    Add-Type -AssemblyName System.Net.Http
    $handler = [System.Net.Http.HttpClientHandler]::new()
    $client = [System.Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromHours(4)
    $client.DefaultRequestHeaders.UserAgent.ParseAdd('VideoWare-LocalTTS-Provisioner/1.0')
    try {
        $response = $client.GetAsync($url, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
        try {
            $response.EnsureSuccessStatusCode()
            $inputStream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
            try {
                $outputStream = [IO.File]::Open($partial, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                try { $inputStream.CopyToAsync($outputStream).GetAwaiter().GetResult() }
                finally { $outputStream.Dispose() }
            }
            finally { $inputStream.Dispose() }
        }
        finally { $response.Dispose() }
    }
    finally {
        $client.Dispose()
        $handler.Dispose()
    }
    $downloadHash = Get-Sha256 -Path $partial
    if ($downloadHash -ne $ExpectedSha256) {
        throw "Downloaded model '$FileName' failed SHA-256 validation. Expected $ExpectedSha256, found $downloadHash. Partial file was preserved at '$partial'."
    }
    Move-Item -LiteralPath $partial -Destination $destination
    return $destination
}

function Ensure-Runtime {
    param(
        [Parameter(Mandatory)][string]$DataRoot,
        [Parameter(Mandatory)][string]$SourcePath,
        [string]$CMakeExe,
        [string]$VulkanSdk
    )
    $runtimePath = Join-Path $DataRoot 'runtime'
    $manifestPath = Join-Path $runtimePath 'runtime.manifest.json'
    if (Test-Path -LiteralPath $runtimePath) {
        if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
            throw "Runtime directory '$runtimePath' exists without a manifest. It was left untouched; inspect it before retrying."
        }
        $existing = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        if (
            $existing.schemaVersion -ne 2 -or
            $existing.engine -ne 'llama.cpp' -or
            $existing.version -ne $script:EngineVersion -or
            $existing.commit -ne $script:EngineCommit -or
            $existing.backend -ne 'Vulkan' -or
            $existing.executable -ne 'llama-server.exe' -or
            -not $existing.runtimeFiles
        ) {
            throw "Existing runtime '$runtimePath' is not the pinned Vulkan build manifest schema. It was not overwritten."
        }
        $existingExe = Join-Path $runtimePath $existing.executable
        if (
            -not (Test-Path -LiteralPath $existingExe -PathType Leaf) -or
            (Get-Sha256 -Path $existingExe) -ne ([string]$existing.executableSha256).ToLowerInvariant()
        ) {
            throw "Existing runtime executable failed manifest verification at '$existingExe'. It was not replaced."
        }
        $expectedHashes = [ordered]@{}
        foreach ($property in $existing.runtimeFiles.PSObject.Properties) {
            $expectedHashes[$property.Name] = ([string]$property.Value).ToLowerInvariant()
        }
        $actualHashes = Get-RuntimeFileHashes -RuntimePath $runtimePath
        $missingFiles = @($expectedHashes.Keys | Where-Object { -not $actualHashes.Contains($_) })
        $unexpectedFiles = @($actualHashes.Keys | Where-Object { -not $expectedHashes.Contains($_) })
        if ($missingFiles.Count -gt 0 -or $unexpectedFiles.Count -gt 0) {
            throw "Existing runtime file set differs from runtime.manifest.json. Missing: $($missingFiles -join ', '); unexpected: $($unexpectedFiles -join ', '). It was not replaced."
        }
        foreach ($key in $expectedHashes.Keys) {
            if ($actualHashes[$key] -ne $expectedHashes[$key]) {
                throw "Existing runtime file '$key' failed manifest SHA-256 verification. It was not replaced."
            }
        }
        Write-Host 'Verified existing pinned llama-server Vulkan runtime and all runtime file hashes.'
        return $runtimePath
    }

    $buildRoot = Join-Path $DataRoot 'build'
    $buildPath = Join-Path $buildRoot ('llama.cpp-' + $script:EngineVersion + '-' + $script:EngineCommit.Substring(0, 8))
    New-Item -ItemType Directory -Path $buildRoot -Force | Out-Null
    $cache = Join-Path $buildPath 'CMakeCache.txt'
    if (Test-Path -LiteralPath $buildPath) {
        if (-not (Test-Path -LiteralPath $cache -PathType Leaf)) {
            throw "Existing build directory '$buildPath' has no CMakeCache.txt. It was preserved; inspect it before retrying."
        }
        $cacheText = Get-Content -LiteralPath $cache -Raw
        $normalizedSourcePath = $SourcePath.Replace('\', '/')
        $expectedSourceEntry = 'CMAKE_HOME_DIRECTORY:INTERNAL=' + [regex]::Escape($normalizedSourcePath)
        if ($cacheText -notmatch 'GGML_VULKAN:BOOL=ON' -or $cacheText -notmatch $expectedSourceEntry -or $cacheText -notmatch 'CMAKE_GENERATOR:INTERNAL=Visual Studio 17 2022') {
            throw "Existing build directory '$buildPath' does not match the pinned source/Vulkan configuration. It was not modified."
        }
    }
    else {
        $cmakeArgs = @(
            '-S', $SourcePath, '-B', $buildPath,
            '-G', 'Visual Studio 17 2022', '-A', 'x64',
            '-DGGML_VULKAN=ON',
            '-DLLAMA_BUILD_COMMON=ON',
            '-DLLAMA_BUILD_TOOLS=ON',
            '-DLLAMA_BUILD_SERVER=ON',
            '-DLLAMA_BUILD_TESTS=OFF',
            '-DLLAMA_BUILD_EXAMPLES=OFF',
            '-DLLAMA_BUILD_APP=OFF',
            '-DLLAMA_BUILD_UI=OFF',
            '-DLLAMA_USE_PREBUILT_UI=OFF',
            '-DLLAMA_OPENSSL=OFF',
            '-DLLAMA_TOOLS_INSTALL=OFF',
            '-DGGML_NATIVE=OFF'
        )
        Invoke-Native -Executable $CMakeExe -Arguments $cmakeArgs -Label 'Configure llama.cpp v1.2.0 with Vulkan'
    }

    $script:BuildLog = Join-Path $DataRoot 'llama-cpp-build.log'
    Invoke-Native -Executable $CMakeExe -Arguments @('--build', $buildPath, '--config', 'Release', '--target', 'llama-server', '--parallel', [string]$BuildJobs) -Label 'Build llama-server Vulkan target'
    $binaryRoot = Join-Path $buildPath 'bin'
    $executable = Get-ChildItem -LiteralPath $binaryRoot -Filter 'llama-server.exe' -File -Recurse |
        Sort-Object -Property Length -Descending | Select-Object -First 1
    if (-not $executable) { throw "Build completed but llama-server.exe was not found under '$binaryRoot'." }

    $stage = Join-Path $DataRoot 'runtime.installing'
    if (Test-Path -LiteralPath $stage) {
        throw "A runtime staging directory exists at '$stage'. Inspect it before retrying; it was not overwritten."
    }
    New-Item -ItemType Directory -Path $stage | Out-Null
    Copy-Item -Path (Join-Path $executable.DirectoryName '*') -Destination $stage -Recurse
    $stagedExe = Join-Path $stage 'llama-server.exe'
    if (-not (Test-Path -LiteralPath $stagedExe -PathType Leaf)) {
        throw "The built executable was not copied to the runtime staging directory '$stage'."
    }
    Copy-Item -LiteralPath (Join-Path $SourcePath 'LICENSE') -Destination (Join-Path $stage 'LLAMA-CPP-LICENSE.txt')
    $runtimeFileHashes = Get-RuntimeFileHashes -RuntimePath $stage
    $manifest = [ordered]@{
        schemaVersion = 2
        engine = 'llama.cpp'
        version = $script:EngineVersion
        commit = $script:EngineCommit
        backend = 'Vulkan'
        executable = 'llama-server.exe'
        executableSha256 = $runtimeFileHashes['llama-server.exe']
        runtimeFiles = $runtimeFileHashes
        builtAtUtc = [DateTime]::UtcNow.ToString('o')
        vulkanSdk = $VulkanSdk
    }
    $manifestJson = $manifest | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText((Join-Path $stage 'runtime.manifest.json'), $manifestJson, [System.Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $stage -Destination $runtimePath
    return $runtimePath
}

try {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        throw 'This provisioning script currently supports Windows x64 only.'
    }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'Windows x64 is required.' }
    $DataDir = [IO.Path]::GetFullPath($DataDir)
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    Write-Host "Video Ware local TTS data root: $DataDir"
    $runtimePath = Join-Path $DataDir 'runtime'
    $runtimeAlreadyProvisioned = Test-Path -LiteralPath (Join-Path $runtimePath 'runtime.manifest.json') -PathType Leaf

    [string]$cmakeExe = $null
    [string]$sdk = $null
    [string]$sourcePath = Join-Path $DataDir 'source\llama.cpp'

    if ($runtimeAlreadyProvisioned) {
        Write-Host 'Pinned llama-server runtime already exists; build tools and source checkout are not required for this verification/provisioning pass.'
    }
    else {
        $gitExe = Assert-RequiredCommand -Name 'git'
        $vs = Assert-VisualStudio2022
        $cmakeExe = Resolve-CMake -ExplicitPath $CMakePath -VisualStudioPath $vs
        $cmakeVersionText = (& $cmakeExe --version 2>&1 | Select-Object -First 1)
        if ($LASTEXITCODE -ne 0 -or [string]$cmakeVersionText -notmatch 'cmake version (\\d+\\.\\d+\\.\\d+)') {
            throw "Could not determine the CMake version from '$cmakeExe'."
        }
        $cmakeVersion = [version]$Matches[1]
        if ($cmakeVersion -lt [version]'3.22.1') {
            throw "CMake 3.22.1 or newer is required for the pinned llama.cpp Vulkan build; found $cmakeVersion."
        }
        $sdk = Assert-VulkanSdk
        Write-Host "Visual Studio toolchain: $vs"
        Write-Host "CMake: $cmakeExe"
        Write-Host "Vulkan SDK: $sdk"
        $sourceRoot = Join-Path $DataDir 'source'
        $sourcePath = Ensure-PinnedSource -SourceRoot $sourceRoot -GitExe $gitExe -AllowNetwork:$AllowNetworkBootstrap
    }
    $null = Ensure-Runtime -DataRoot $DataDir -SourcePath $sourcePath -CMakeExe $cmakeExe -VulkanSdk $sdk

    $modelsDir = Join-Path $DataDir 'models'
    New-Item -ItemType Directory -Path $modelsDir -Force | Out-Null
    $modelPath = Ensure-ModelFile -ModelsDir $modelsDir -FileName $script:ModelName -ExpectedSha256 $script:ModelSha256 -AllowNetwork:$AllowNetworkBootstrap
    $mmprojPath = Ensure-ModelFile -ModelsDir $modelsDir -FileName $script:MmprojName -ExpectedSha256 $script:MmprojSha256 -AllowNetwork:$AllowNetworkBootstrap

    $noticesPath = Join-Path $modelsDir 'MODEL-NOTICES.txt'
    $notices = @(
        'Model: VoxCPM2 GGUF package',
        "Source: https://huggingface.co/$script:ModelRepo",
        "Pinned repository revision: $script:ModelRevision",
        'License: Apache-2.0 (per the upstream GGUF repository metadata)',
        "File: $script:ModelName",
        "SHA-256: $script:ModelSha256",
        "File: $script:MmprojName",
        "SHA-256: $script:MmprojSha256",
        'Do not rename, replace, quantize or mix these paired assets without updating the pinned manifest and validating the new package.'
    ) -join [Environment]::NewLine
    if (Test-Path -LiteralPath $noticesPath) {
        $existingNotices = [IO.File]::ReadAllText($noticesPath)
        if ($existingNotices -ne $notices) {
            throw "Existing model notices at '$noticesPath' differ from the pinned package. They were not overwritten."
        }
    } else {
        [IO.File]::WriteAllText($noticesPath, $notices, [System.Text.UTF8Encoding]::new($false))
    }

    Write-Host ''
    Write-Host 'LOCAL TTS PROVISIONING: PASS' -ForegroundColor Green
    Write-Host "Runtime: $(Join-Path $DataDir 'runtime\llama-server.exe')"
    Write-Host "Model: $modelPath ($script:ModelSha256)"
    Write-Host "mmproj: $mmprojPath ($script:MmprojSha256)"
    Write-Host 'Backend: Vulkan (runtime manifest verified by Worker)'
    Write-Host 'Generation will remain local/offline after provisioning.'
    if ($AllowNetworkBootstrap) {
        Write-Host 'Network bootstrap was explicitly enabled for missing pinned source/model assets.'
    } else {
        Write-Host 'Network bootstrap was disabled; provisioning used only already-present local assets.'
    }
}
catch {
    Write-Error $_
    exit 1
}