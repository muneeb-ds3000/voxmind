<#
.SYNOPSIS
Stages all portable runtimes (frontend, backend, Python 3.12, Ollama sidecar)
and builds the standalone VoxMind desktop app and Windows NSIS installer.
#>
[CmdletBinding()]
param(
    [switch]$SkipFrontendBuild,
    [switch]$SkipPythonStage,
    [switch]$SkipOllamaStage,
    [switch]$SkipInstaller,
    [ValidateSet("universal", "cuda")]
    [string]$OllamaProfile = "universal",
    [string]$OllamaSourceDir = "",
    [string]$PythonArchiveUrl = "https://github.com/astral-sh/python-build-standalone/releases/download/20261110/cpython-3.12.16%2B20261110-x86_64-pc-windows-msvc-install_only_stripped.tar.gz"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$FrontendDir = Join-Path $RepoRoot "frontend"
$BackendDir = Join-Path $RepoRoot "backend"
$DesktopDir = Join-Path $RepoRoot "desktop"
$ResourcesDir = Join-Path $DesktopDir "resources"
$CacheDir = Join-Path $DesktopDir ".build-cache"

function Reset-Directory {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (Test-Path -LiteralPath $Path) {
        Remove-Item -LiteralPath $Path -Recurse -Force
    }
    New-Item -ItemType Directory -Path $Path -Force | Out-Null
}

function Remove-PycArtifacts {
    param([Parameter(Mandatory = $true)][string]$RootDir)
    if (-not (Test-Path -LiteralPath $RootDir)) { return }
    Get-ChildItem -LiteralPath $RootDir -Directory -Filter "__pycache__" -Recurse -Force -ErrorAction SilentlyContinue |
        Remove-Item -Recurse -Force
    Get-ChildItem -LiteralPath $RootDir -Recurse -Force -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension -eq ".pyc" -or $_.Extension -eq ".pyo" } |
        Remove-Item -Force
}

function Invoke-Checked {
    param(
        [Parameter(Mandatory = $true)][string]$StepName,
        [Parameter(Mandatory = $true)][scriptblock]$Command
    )
    $global:LASTEXITCODE = 0
    & $Command
    if ($LASTEXITCODE -ne 0) {
        throw "$StepName failed with exit code $LASTEXITCODE."
    }
}

function Invoke-IsolatedPython {
    param(
        [Parameter(Mandatory = $true)][string]$PythonExe,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$StepName
    )
    $envKeys = @(
        "PYTHONHOME",
        "PYTHONPATH",
        "VIRTUAL_ENV",
        "CONDA_PREFIX",
        "PIP_REQUIRE_VIRTUALENV",
        "PYTHONNOUSERSITE",
        "PYTHONUTF8"
    )
    $saved = @{}
    foreach ($k in $envKeys) {
        $item = Get-Item -Path "Env:$k" -ErrorAction SilentlyContinue
        $saved[$k] = if ($null -ne $item) { $item.Value } else { $null }
    }

    try {
        foreach ($k in @("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "CONDA_PREFIX", "PIP_REQUIRE_VIRTUALENV")) {
            Remove-Item -Path "Env:$k" -ErrorAction SilentlyContinue
        }
        $env:PYTHONNOUSERSITE = "1"
        $env:PYTHONUTF8 = "1"

        Invoke-Checked -StepName $StepName -Command {
            & $PythonExe @Arguments
        }
    }
    finally {
        foreach ($k in $envKeys) {
            if ($null -eq $saved[$k]) {
                Remove-Item -Path "Env:$k" -ErrorAction SilentlyContinue
            }
            else {
                Set-Item -Path "Env:$k" -Value $saved[$k]
            }
        }
    }
}

function Get-DirectorySizeMB {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) {
        return 0.0
    }
    $bytes = (Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue |
        Measure-Object -Property Length -Sum).Sum
    if ($null -eq $bytes) { return 0.0 }
    return [math]::Round(($bytes / 1MB), 1)
}

function Resolve-OllamaSource {
    param([string]$ExplicitDir)
    if ($ExplicitDir -and $ExplicitDir.Trim()) {
        return $ExplicitDir.Trim()
    }
    $candidates = @()
    if ($env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA "Programs\Ollama")
    }
    $candidates += "C:\Program Files\Ollama"
    $cmd = Get-Command "ollama.exe" -ErrorAction SilentlyContinue
    if ($cmd) {
        $candidates += (Split-Path -Path $cmd.Source -Parent)
    }
    foreach ($dir in $candidates) {
        if ($dir -and (Test-Path -LiteralPath (Join-Path $dir "ollama.exe"))) {
            return $dir
        }
    }
    throw "Could not locate local Ollama installation. Pass -OllamaSourceDir explicitly."
}

New-Item -ItemType Directory -Path $ResourcesDir -Force | Out-Null
New-Item -ItemType Directory -Path $CacheDir -Force | Out-Null

# ---------------------------------------------------------------------------
# Stage 1: Frontend Next.js Standalone
# ---------------------------------------------------------------------------
Write-Host "`n=== Stage 1: Staging Next.js Standalone Frontend ===" -ForegroundColor Cyan
if (-not $SkipFrontendBuild) {
    Push-Location $FrontendDir
    try {
        Invoke-Checked -StepName "Frontend build (npm run build)" -Command {
            & npm.cmd run build
        }
    }
    finally {
        Pop-Location
    }
}

$StandaloneSrc = Join-Path $FrontendDir ".next\standalone"
if (-not (Test-Path -LiteralPath (Join-Path $StandaloneSrc "server.js"))) {
    throw "Frontend standalone server missing at $StandaloneSrc\server.js"
}

$FrontendRes = Join-Path $ResourcesDir "frontend"
Reset-Directory -Path $FrontendRes

Get-ChildItem -LiteralPath $StandaloneSrc -Force | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $FrontendRes $_.Name) -Recurse -Force
}

$StaticSrc = Join-Path $FrontendDir ".next\static"
if (Test-Path -LiteralPath $StaticSrc) {
    $ResNextDir = Join-Path $FrontendRes ".next"
    New-Item -ItemType Directory -Path $ResNextDir -Force | Out-Null
    Copy-Item -LiteralPath $StaticSrc -Destination (Join-Path $ResNextDir "static") -Recurse -Force
}

$PublicSrc = Join-Path $FrontendDir "public"
if (Test-Path -LiteralPath $PublicSrc) {
    Copy-Item -LiteralPath $PublicSrc -Destination (Join-Path $FrontendRes "public") -Recurse -Force
}

# Strip any .env* files copied by Next.js standalone tracing
Get-ChildItem -LiteralPath $FrontendRes -Filter ".env*" -Recurse -Force -File -ErrorAction SilentlyContinue |
    Remove-Item -Force

if (-not (Test-Path -LiteralPath (Join-Path $FrontendRes "server.js"))) {
    throw "Failed to stage desktop/resources/frontend/server.js"
}

# ---------------------------------------------------------------------------
# Stage 2: Backend Application Source & Migrations
# ---------------------------------------------------------------------------
Write-Host "`n=== Stage 2: Staging Backend Application ===" -ForegroundColor Cyan
$BackendRes = Join-Path $ResourcesDir "backend"
Reset-Directory -Path $BackendRes

Copy-Item -LiteralPath (Join-Path $BackendDir "app") -Destination (Join-Path $BackendRes "app") -Recurse -Force
Copy-Item -LiteralPath (Join-Path $BackendDir "alembic") -Destination (Join-Path $BackendRes "alembic") -Recurse -Force
Copy-Item -LiteralPath (Join-Path $BackendDir "alembic.ini") -Destination (Join-Path $BackendRes "alembic.ini") -Force
Copy-Item -LiteralPath (Join-Path $BackendDir "run_desktop_backend.py") -Destination (Join-Path $BackendRes "run_desktop_backend.py") -Force

Remove-PycArtifacts -RootDir $BackendRes

# ---------------------------------------------------------------------------
# Stage 3: Portable Relocatable Python 3.12 Runtime
# ---------------------------------------------------------------------------
Write-Host "`n=== Stage 3: Staging Relocatable Python 3.12 Runtime ===" -ForegroundColor Cyan
$PythonRes = Join-Path $ResourcesDir "python"
$PythonExe = Join-Path $PythonRes "python.exe"
$PipCacheDir = Join-Path $CacheDir "pip"
New-Item -ItemType Directory -Path $PipCacheDir -Force | Out-Null

if (-not $SkipPythonStage) {
    $ArchivePath = Join-Path $CacheDir "cpython-3.12-win64-stripped.tar.gz"
    if (-not (Test-Path -LiteralPath $ArchivePath) -or ((Get-Item -LiteralPath $ArchivePath).Length -lt 1MB)) {
        Write-Host "Downloading relocatable Python 3.12 runtime..."
        $TmpArchive = "$ArchivePath.tmp"
        if (Test-Path -LiteralPath $TmpArchive) {
            Remove-Item -LiteralPath $TmpArchive -Force
        }
        $CurlCmd = Get-Command "curl.exe" -ErrorAction SilentlyContinue
        if ($CurlCmd) {
            Invoke-Checked -StepName "Download python-build-standalone" -Command {
                & $CurlCmd.Source -fL --retry 3 --output $TmpArchive $PythonArchiveUrl
            }
        }
        else {
            Invoke-WebRequest -Uri $PythonArchiveUrl -OutFile $TmpArchive
        }
        Move-Item -LiteralPath $TmpArchive -Destination $ArchivePath -Force
    }
    else {
        Write-Host "Using cached Python runtime archive: $ArchivePath"
    }

    if (Test-Path -LiteralPath $PythonRes) {
        Remove-Item -LiteralPath $PythonRes -Recurse -Force
    }
    Invoke-Checked -StepName "Extract relocatable Python archive" -Command {
        & tar.exe -xzf $ArchivePath -C $ResourcesDir
    }
    if (-not (Test-Path -LiteralPath $PythonExe)) {
        throw "Extracted Python interpreter missing at $PythonExe"
    }

    $ReqsFile = Join-Path $BackendDir "requirements-desktop.txt"
    Invoke-IsolatedPython -PythonExe $PythonExe -Arguments @("-m", "pip", "install", "--cache-dir", $PipCacheDir, "--upgrade", "pip") -StepName "Upgrade pip"
    Invoke-IsolatedPython -PythonExe $PythonExe -Arguments @("-m", "pip", "install", "--cache-dir", $PipCacheDir, "--index-url", "https://download.pytorch.org/whl/cpu", "torch") -StepName "Install CPU PyTorch"
    Invoke-IsolatedPython -PythonExe $PythonExe -Arguments @("-m", "pip", "install", "--cache-dir", $PipCacheDir, "-r", $ReqsFile) -StepName "Install backend desktop requirements"
    Invoke-IsolatedPython -PythonExe $PythonExe -Arguments @("-m", "spacy", "download", "en_core_web_sm") -StepName "Install spaCy en_core_web_sm"

    # Swap CPU-only onnxruntime for onnxruntime-directml so DirectML GPU TTS works without DLL collisions.
    Invoke-IsolatedPython -PythonExe $PythonExe -Arguments @("-m", "pip", "uninstall", "-y", "onnxruntime") -StepName "Remove CPU-only onnxruntime"
    Invoke-IsolatedPython -PythonExe $PythonExe -Arguments @("-m", "pip", "install", "--cache-dir", $PipCacheDir, "--force-reinstall", "--no-deps", "onnxruntime-directml") -StepName "Install onnxruntime-directml"

    # Trim stdlib/test/header bloat safely to stay well below NSIS's 2 GB ceiling
    foreach ($relTrim in @(
        "Lib\test",
        "Lib\idlelib",
        "Lib\tkinter",
        "Lib\turtledemo",
        "Lib\ensurepip",
        "Lib\site-packages\torch\include",
        "Lib\site-packages\torch\test"
    )) {
        $trimPath = Join-Path $PythonRes $relTrim
        if (Test-Path -LiteralPath $trimPath) {
            Remove-Item -LiteralPath $trimPath -Recurse -Force
        }
    }
    Remove-PycArtifacts -RootDir (Join-Path $PythonRes "Lib")
}

if (-not (Test-Path -LiteralPath $PythonExe)) {
    throw "Bundled Python executable missing at $PythonExe"
}

Write-Host "Pre-staging NLTK punkt/punkt_tab tokenizers into desktop/resources/backend/bundled_nltk..."
$BundledNltk = Join-Path $BackendRes "bundled_nltk"
$CachedNltk = Join-Path $CacheDir "bundled_nltk"
if ((Test-Path -LiteralPath (Join-Path $CachedNltk "tokenizers\punkt")) -and
    (Test-Path -LiteralPath (Join-Path $CachedNltk "tokenizers\punkt_tab"))) {
    Write-Host "Using cached NLTK tokenizers from $CachedNltk"
    Reset-Directory -Path $BundledNltk
    Copy-Item -LiteralPath (Join-Path $CachedNltk "tokenizers") -Destination (Join-Path $BundledNltk "tokenizers") -Recurse -Force
} else {
    New-Item -ItemType Directory -Path $BundledNltk -Force | Out-Null
    $NltkCode = @"
import nltk
from pathlib import Path
dst = str(Path(r'$BundledNltk').resolve())
nltk.data.path.insert(0, dst)
for pkg in ('punkt', 'punkt_tab'):
    ok = nltk.download(pkg, download_dir=dst, quiet=True)
    if not ok:
        raise SystemExit(f'Failed to download NLTK {pkg}')
"@
    Invoke-IsolatedPython -PythonExe $PythonExe -Arguments @("-c", $NltkCode) -StepName "Pre-stage NLTK tokenizers"
    if ((Test-Path -LiteralPath (Join-Path $BundledNltk "tokenizers\punkt")) -and
        (Test-Path -LiteralPath (Join-Path $BundledNltk "tokenizers\punkt_tab"))) {
        Reset-Directory -Path $CachedNltk
        Copy-Item -LiteralPath (Join-Path $BundledNltk "tokenizers") -Destination (Join-Path $CachedNltk "tokenizers") -Recurse -Force
    }
}

if (-not (Test-Path -LiteralPath (Join-Path $BundledNltk "tokenizers\punkt")) -or
    -not (Test-Path -LiteralPath (Join-Path $BundledNltk "tokenizers\punkt_tab"))) {
    throw "Bundled NLTK tokenizers missing after download under $BundledNltk"
}

Write-Host "Running hermetic bundled Python import sanity check..."
$SanityCode = @"
import fastapi, uvicorn, sqlalchemy, alembic
import fitz, pdfplumber, docx, pptx, ebooklib, bs4, markdown, striprtf
import PIL, pillow_heif, filetype
import psutil, cpuinfo, pynvml, huggingface_hub
import rapidocr_onnxruntime, sumy, nltk, numpy, faster_whisper
import ollama, kokoro, kokoro_onnx, onnxruntime as ort, soundfile, spacy, en_core_web_sm, torch
assert torch.cuda.is_available() is False, 'Expected CPU-only PyTorch in portable bundle'
assert 'DmlExecutionProvider' in ort.get_available_providers(), f'Missing DmlExecutionProvider: {ort.get_available_providers()}'
nlp = en_core_web_sm.load()
assert nlp is not None
print('HERMETIC_PYTHON_SANITY_OK', torch.__version__, spacy.__version__, ort.__version__, ort.get_available_providers())
"@
Invoke-IsolatedPython -PythonExe $PythonExe -Arguments @("-c", $SanityCode) -StepName "Hermetic Python import sanity check"

# ---------------------------------------------------------------------------
# Stage 4: Portable Ollama Sidecar
# ---------------------------------------------------------------------------
Write-Host "`n=== Stage 4: Staging Portable Ollama Sidecar ($OllamaProfile) ===" -ForegroundColor Cyan
$OllamaRes = Join-Path $ResourcesDir "ollama"
if (-not $SkipOllamaStage) {
    $ResolvedOllamaSrc = Resolve-OllamaSource -ExplicitDir $OllamaSourceDir
    $OllamaSrcLib = Join-Path $ResolvedOllamaSrc "lib\ollama"
    if (-not (Test-Path -LiteralPath $OllamaSrcLib)) {
        throw "Ollama library folder missing at $OllamaSrcLib"
    }

    Reset-Directory -Path $OllamaRes
    $OllamaResLib = Join-Path $OllamaRes "lib\ollama"
    New-Item -ItemType Directory -Path $OllamaResLib -Force | Out-Null

    Copy-Item -LiteralPath (Join-Path $ResolvedOllamaSrc "ollama.exe") -Destination (Join-Path $OllamaRes "ollama.exe") -Force
    Get-ChildItem -LiteralPath $OllamaSrcLib -File | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $OllamaResLib $_.Name) -Force
    }

    $VulkanSrc = Join-Path $OllamaSrcLib "vulkan"
    if (Test-Path -LiteralPath $VulkanSrc) {
        Copy-Item -LiteralPath $VulkanSrc -Destination (Join-Path $OllamaResLib "vulkan") -Recurse -Force
    }

    if ($OllamaProfile -eq "cuda") {
        $CudaSrc = Join-Path $OllamaSrcLib "cuda_v12"
        if (-not (Test-Path -LiteralPath $CudaSrc)) {
            throw "Requested -OllamaProfile cuda but $CudaSrc does not exist."
        }
        Copy-Item -LiteralPath $CudaSrc -Destination (Join-Path $OllamaResLib "cuda_v12") -Recurse -Force
    }
}

$StagedOllamaExe = Join-Path $OllamaRes "ollama.exe"
if (-not (Test-Path -LiteralPath $StagedOllamaExe)) {
    throw "Bundled Ollama executable missing at $StagedOllamaExe"
}
Invoke-Checked -StepName "Verify staged Ollama version" -Command {
    & $StagedOllamaExe --version
}

# ---------------------------------------------------------------------------
# Stage 5: Staged Size Summary & Electron Builder
# ---------------------------------------------------------------------------
Write-Host "`n=== Stage 5: Resource Footprint & Electron Packaging ===" -ForegroundColor Cyan
$FrontendMB = Get-DirectorySizeMB -Path $FrontendRes
$BackendMB = Get-DirectorySizeMB -Path $BackendRes
$PythonMB = Get-DirectorySizeMB -Path $PythonRes
$OllamaMB = Get-DirectorySizeMB -Path $OllamaRes
$TotalStagedMB = [math]::Round(($FrontendMB + $BackendMB + $PythonMB + $OllamaMB), 1)

Write-Host ("  resources/frontend : {0,8:N1} MB" -f $FrontendMB)
Write-Host ("  resources/backend  : {0,8:N1} MB" -f $BackendMB)
Write-Host ("  resources/python   : {0,8:N1} MB" -f $PythonMB)
Write-Host ("  resources/ollama   : {0,8:N1} MB" -f $OllamaMB)
Write-Host ("  TOTAL STAGED       : {0,8:N1} MB" -f $TotalStagedMB)

Push-Location $DesktopDir
try {
    Invoke-Checked -StepName "Electron unpacked build (pack:win)" -Command {
        & npm.cmd run pack:win
    }

    $UnpackedDir = Join-Path $DesktopDir "dist\win-unpacked"
    $UnpackedExe = Join-Path $UnpackedDir "VoxMind.exe"
    if (-not (Test-Path -LiteralPath $UnpackedExe)) {
        throw "Unpacked desktop binary missing at $UnpackedExe"
    }
    foreach ($sub in @("frontend", "backend", "python", "ollama")) {
        $subPath = Join-Path $UnpackedDir "resources\$sub"
        if (-not (Test-Path -LiteralPath $subPath)) {
            throw "Packaged resource folder missing at $subPath"
        }
    }
    $UnpackedNextPkg = Join-Path $UnpackedDir "resources\frontend\node_modules\next\package.json"
    if (-not (Test-Path -LiteralPath $UnpackedNextPkg)) {
        throw "Packaged Next.js runtime dependency missing at $UnpackedNextPkg"
    }
    $UnpackedTray = Join-Path $UnpackedDir "resources\app.asar.unpacked\assets\tray.png"
    if (-not (Test-Path -LiteralPath $UnpackedTray)) {
        throw "Unpacked desktop tray asset missing at $UnpackedTray"
    }

    if (-not $SkipInstaller) {
        Invoke-Checked -StepName "Windows NSIS Installer build (dist:win)" -Command {
            & npm.cmd run dist:win
        }

        $PkgJson = Get-Content -LiteralPath (Join-Path $DesktopDir "package.json") -Raw | ConvertFrom-Json
        $InstallerName = "VoxMind-Setup-$($PkgJson.version)-x64.exe"
        $InstallerPath = Join-Path $DesktopDir "dist\$InstallerName"
        if (-not (Test-Path -LiteralPath $InstallerPath)) {
            throw "Expected NSIS installer missing at $InstallerPath"
        }

        $LatestYml = Join-Path $DesktopDir "dist\latest.yml"
        if (-not (Test-Path -LiteralPath $LatestYml)) {
            throw "Expected auto-update metadata missing at $LatestYml"
        }
        $LatestYmlRaw = Get-Content -LiteralPath $LatestYml -Raw
        if ($LatestYmlRaw -notmatch "sha512:" -or $LatestYmlRaw -notmatch "VoxMind-Setup-") {
            throw "Auto-update metadata in $LatestYml is missing expected NSIS fields."
        }

        $AppUpdateYml = Join-Path $UnpackedDir "resources\app-update.yml"
        if (-not (Test-Path -LiteralPath $AppUpdateYml)) {
            throw "Packaged app-update.yml missing at $AppUpdateYml"
        }

        $InstallerBytes = (Get-Item -LiteralPath $InstallerPath).Length
        $InstallerMB = [math]::Round(($InstallerBytes / 1MB), 1)
        $Header = New-Object byte[] 2
        $Fs = [System.IO.File]::OpenRead($InstallerPath)
        try {
            [void]$Fs.Read($Header, 0, 2)
        }
        finally {
            $Fs.Dispose()
        }
        if ($Header[0] -ne 0x4D -or $Header[1] -ne 0x5A) {
            throw "Installer $InstallerPath does not have a valid PE MZ header."
        }
        if ($InstallerMB -ge 2048.0) {
            throw "Installer size ($InstallerMB MB) reached/exceeded NSIS 2048 MB limit."
        }

        Write-Host ("`nNSIS INSTALLER READY: {0} ({1:N1} MB / {2} bytes)" -f $InstallerPath, $InstallerMB, $InstallerBytes) -ForegroundColor Green
        Write-Host ("AUTO-UPDATE MANIFEST : {0}" -f $LatestYml) -ForegroundColor Green
    }
}
finally {
    Pop-Location
}
