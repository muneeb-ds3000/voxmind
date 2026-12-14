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
    [ValidateSet("tauri", "electron")]
    [string]$Shell = "tauri",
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
$TauriDir = Join-Path $RepoRoot "src-tauri"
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
# Stage 1: Frontend Next.js Static Export (A7 — Zero-Node UI Bundle)
# ---------------------------------------------------------------------------
Write-Host "`n=== Stage 1: Staging Next.js Static Export Frontend ===" -ForegroundColor Cyan
if (-not $SkipFrontendBuild) {
    Push-Location $FrontendDir
    try {
        Invoke-Checked -StepName "Frontend static build (npm run build)" -Command {
            & npm.cmd run build
        }
    }
    finally {
        Pop-Location
    }
}

$StaticExportSrc = Join-Path $FrontendDir "out"
if (-not (Test-Path -LiteralPath (Join-Path $StaticExportSrc "index.html"))) {
    throw "Frontend static export missing at $StaticExportSrc\index.html"
}

$FrontendRes = Join-Path $ResourcesDir "frontend"
Reset-Directory -Path $FrontendRes

Get-ChildItem -LiteralPath $StaticExportSrc -Force | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $FrontendRes $_.Name) -Recurse -Force
}

# Strip any .env* files if present
Get-ChildItem -LiteralPath $FrontendRes -Filter ".env*" -Recurse -Force -File -ErrorAction SilentlyContinue |
    Remove-Item -Force

if (-not (Test-Path -LiteralPath (Join-Path $FrontendRes "index.html"))) {
    throw "Failed to stage desktop/resources/frontend/index.html"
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
    Invoke-IsolatedPython -PythonExe $PythonExe -Arguments @("-m", "pip", "install", "--cache-dir", $PipCacheDir, "-r", $ReqsFile) -StepName "Install slim ONNX backend desktop requirements"

    # Trim stdlib/test/header bloat safely to keep the installer ultra-compact
    foreach ($relTrim in @(
        "Lib\test",
        "Lib\idlelib",
        "Lib\tkinter",
        "Lib\turtledemo",
        "Lib\ensurepip"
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
import importlib.util
import fastapi, uvicorn, sqlalchemy, alembic
import fitz, pdfplumber, docx, pptx, ebooklib, bs4, markdown, striprtf
import PIL, pillow_heif, filetype
import psutil, cpuinfo, pynvml, huggingface_hub
import rapidocr_onnxruntime, sumy, nltk, numpy, faster_whisper
import ollama, kokoro_onnx, onnxruntime as ort, soundfile, espeakng_loader, phonemizer
assert importlib.util.find_spec('torch') is None, 'PyTorch should be stripped from slim ONNX desktop bundle'
assert importlib.util.find_spec('spacy') is None, 'spaCy should be stripped from slim ONNX desktop bundle'
assert 'CPUExecutionProvider' in ort.get_available_providers(), f'Missing CPUExecutionProvider: {ort.get_available_providers()}'
print('HERMETIC_PYTHON_SANITY_OK_SLIM_ONNX', ort.__version__, ort.get_available_providers())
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
# Stage 5: Staged Size Summary & Desktop Packaging (Tauri v2 or Electron)
# ---------------------------------------------------------------------------
Write-Host "`n=== Stage 5: Resource Footprint & $Shell Packaging ===" -ForegroundColor Cyan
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

$DistDir = Join-Path $DesktopDir "dist"
$UnpackedDir = Join-Path $DistDir "win-unpacked"
$PkgJson = Get-Content -LiteralPath (Join-Path $DesktopDir "package.json") -Raw | ConvertFrom-Json
$InstallerName = "VoxMind-Setup-$($PkgJson.version)-x64.exe"
$InstallerPath = Join-Path $DistDir $InstallerName
$LatestYml = Join-Path $DistDir "latest.yml"

if ($Shell -eq "tauri") {
    $CargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
    if (Test-Path -LiteralPath $CargoBin) {
        $env:PATH = "$CargoBin;$env:PATH"
    }
    $TauriCli = Join-Path $DesktopDir "node_modules\.bin\tauri.cmd"
    if (-not (Test-Path -LiteralPath $TauriCli)) {
        throw "Tauri CLI missing at $TauriCli. Run 'npm install' inside desktop/ first."
    }

    Push-Location $RepoRoot
    try {
        if ($SkipInstaller) {
            Push-Location $TauriDir
            try {
                Invoke-Checked -StepName "Tauri v2 Rust release binary (cargo build --release)" -Command {
                    & cargo build --release
                }
            }
            finally {
                Pop-Location
            }
        }
        else {
            Invoke-Checked -StepName "Tauri v2 Release & NSIS Installer build" -Command {
                & $TauriCli build --bundles nsis
            }
        }
    }
    finally {
        Pop-Location
    }

    $TauriExe = Join-Path $TauriDir "target\release\VoxMind.exe"
    if (-not (Test-Path -LiteralPath $TauriExe)) {
        throw "Compiled Tauri binary missing at $TauriExe"
    }
    $TauriExeMB = [math]::Round(((Get-Item -LiteralPath $TauriExe).Length / 1MB), 2)
    Write-Host ("  Tauri VoxMind.exe  : {0,8:N2} MB" -f $TauriExeMB) -ForegroundColor Cyan

    # Assemble clean unpacked standalone directory (zero Electron/Chromium files!)
    Reset-Directory -Path $UnpackedDir
    Copy-Item -LiteralPath $TauriExe -Destination (Join-Path $UnpackedDir "VoxMind.exe") -Force
    $UnpackedResourcesDir = Join-Path $UnpackedDir "resources"
    New-Item -ItemType Directory -Path $UnpackedResourcesDir -Force | Out-Null
    foreach ($sub in @("frontend", "backend", "python", "ollama")) {
        $srcSub = Join-Path $ResourcesDir $sub
        $dstSub = Join-Path $UnpackedResourcesDir $sub
        & robocopy $srcSub $dstSub /E /NFL /NDL /NJH /NJS /NC /NS | Out-Null
        if ($LASTEXITCODE -ge 8) {
            throw "robocopy failed staging unpacked $sub (exit $LASTEXITCODE)"
        }
    }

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
    $UnpackedFrontendIndex = Join-Path $UnpackedDir "resources\frontend\index.html"
    if (-not (Test-Path -LiteralPath $UnpackedFrontendIndex)) {
        throw "Packaged static frontend index missing at $UnpackedFrontendIndex"
    }
    $UnpackedFileView = Join-Path $UnpackedDir "resources\frontend\app\files\view.html"
    if (-not (Test-Path -LiteralPath $UnpackedFileView)) {
        throw "Packaged static file detail route missing at $UnpackedFileView"
    }
    $UnpackedNodeModules = Join-Path $UnpackedDir "resources\frontend\node_modules"
    if (Test-Path -LiteralPath $UnpackedNodeModules) {
        throw "Unexpected Node.js runtime dependency folder found in static frontend at $UnpackedNodeModules"
    }

    if (-not $SkipInstaller) {
        $NsisDir = Join-Path $TauriDir "target\release\bundle\nsis"
        $BuiltNsis = Get-ChildItem -LiteralPath $NsisDir -Filter "*-setup.exe" -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 1
        if (-not $BuiltNsis) {
            throw "Expected Tauri NSIS installer missing under $NsisDir"
        }
        New-Item -ItemType Directory -Path $DistDir -Force | Out-Null
        Copy-Item -LiteralPath $BuiltNsis.FullName -Destination $InstallerPath -Force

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

        # Emit GitHub Releases compatible latest.yml (SHA-512 base64 + size)
        $Sha512 = [System.Security.Cryptography.SHA512]::Create()
        try {
            $Stream = [System.IO.File]::OpenRead($InstallerPath)
            try {
                $HashBytes = $Sha512.ComputeHash($Stream)
            }
            finally {
                $Stream.Dispose()
            }
        }
        finally {
            $Sha512.Dispose()
        }
        $Sha512B64 = [Convert]::ToBase64String($HashBytes)
        $ReleaseDate = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
        $YmlContent = @"
version: $($PkgJson.version)
files:
  - url: $InstallerName
    sha512: $Sha512B64
    size: $InstallerBytes
path: $InstallerName
sha512: $Sha512B64
releaseDate: '$ReleaseDate'
"@
        Set-Content -LiteralPath $LatestYml -Value $YmlContent -Encoding UTF8

        Write-Host ("`nNSIS INSTALLER READY (Tauri v2): {0} ({1:N1} MB / {2} bytes)" -f $InstallerPath, $InstallerMB, $InstallerBytes) -ForegroundColor Green
        Write-Host ("AUTO-UPDATE MANIFEST           : {0}" -f $LatestYml) -ForegroundColor Green
    }
}
else {
    Push-Location $DesktopDir
    try {
        Invoke-Checked -StepName "Electron unpacked build (pack:win)" -Command {
            & npm.cmd run pack:win
        }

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
        $UnpackedFrontendIndex = Join-Path $UnpackedDir "resources\frontend\index.html"
        if (-not (Test-Path -LiteralPath $UnpackedFrontendIndex)) {
            throw "Packaged static frontend index missing at $UnpackedFrontendIndex"
        }
        $UnpackedFileView = Join-Path $UnpackedDir "resources\frontend\app\files\view.html"
        if (-not (Test-Path -LiteralPath $UnpackedFileView)) {
            throw "Packaged static file detail route missing at $UnpackedFileView"
        }
        $UnpackedNodeModules = Join-Path $UnpackedDir "resources\frontend\node_modules"
        if (Test-Path -LiteralPath $UnpackedNodeModules) {
            throw "Unexpected Node.js runtime dependency folder found in static frontend at $UnpackedNodeModules"
        }
        $UnpackedTray = Join-Path $UnpackedDir "resources\app.asar.unpacked\assets\tray.png"
        if (-not (Test-Path -LiteralPath $UnpackedTray)) {
            throw "Unpacked desktop tray asset missing at $UnpackedTray"
        }

        if (-not $SkipInstaller) {
            Invoke-Checked -StepName "Windows NSIS Installer build (dist:win)" -Command {
                & npm.cmd run dist:win
            }

            if (-not (Test-Path -LiteralPath $InstallerPath)) {
                throw "Expected NSIS installer missing at $InstallerPath"
            }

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

            Write-Host ("`nNSIS INSTALLER READY (Electron): {0} ({1:N1} MB / {2} bytes)" -f $InstallerPath, $InstallerMB, $InstallerBytes) -ForegroundColor Green
            Write-Host ("AUTO-UPDATE MANIFEST           : {0}" -f $LatestYml) -ForegroundColor Green
        }
    }
    finally {
        Pop-Location
    }
}
