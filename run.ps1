# VoxMind — dev launcher.
#
#   .\run.ps1            # auto-detect the tier (what a real user gets)
#   .\run.ps1 A          # force Tier A
#   .\run.ps1 B          # force Tier B
#   .\run.ps1 C          # force Tier C
#   .\run.ps1 A -Cpu     # force Tier A on the CPU-only path (Kokoro instead of
#                        #   Chatterbox) — exercises the GPU-gated fallback
#   .\run.ps1 -Frontend  # start the Next.js dev server instead
#
# Starts ONE service so each has its own window and its own log. Run the backend
# in one terminal and `.\run.ps1 -Frontend` in another.

param(
    [ValidateSet('A', 'B', 'C', '')]
    [string]$Tier = '',

    [switch]$Cpu,        # force usable_gpu = off
    [switch]$Frontend,   # run the frontend instead of the backend
    [int]$Port = 8000
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

if ($Frontend) {
    Write-Host "VoxMind frontend -> http://localhost:3000" -ForegroundColor Cyan
    Write-Host "(keep this port: the backend's CORS allowlist only contains :3000)" -ForegroundColor DarkGray
    Set-Location (Join-Path $root 'frontend')
    npm run dev
    return
}

# Tesseract and LibreOffice are found via PATH; a shell opened before they were
# installed still has the old copy, so rebuild it from the registry each time.
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
            [Environment]::GetEnvironmentVariable('Path', 'User')

if ($Tier) {
    $env:TIER_OVERRIDE = $Tier
    $label = "Tier $Tier (forced)"
} else {
    Remove-Item Env:\TIER_OVERRIDE -ErrorAction SilentlyContinue
    $label = 'auto-detect'
}

if ($Cpu) {
    $env:GPU_OVERRIDE = 'off'
    $label += ', GPU disabled'
} else {
    Remove-Item Env:\GPU_OVERRIDE -ErrorAction SilentlyContinue
}

# What that combination actually selects, so the window says what to expect.
$engines = switch ($Tier) {
    'A'     { if ($Cpu) { 'PaddleOCR + Gemma 12B + Kokoro' } else { 'PaddleOCR + Gemma 12B + Chatterbox' } }
    'B'     { 'PaddleOCR + Gemma 4B + Kokoro' }
    'C'     { 'Tesseract + sumy + Piper  (no Explain, no image description)' }
    default { 'chosen by hardware detection' }
}

Write-Host ""
Write-Host "  VoxMind backend  ->  http://localhost:$Port" -ForegroundColor Cyan
Write-Host "  Mode    : $label" -ForegroundColor Yellow
Write-Host "  Engines : $engines" -ForegroundColor DarkGray
Write-Host "  Docs    : http://localhost:$Port/docs" -ForegroundColor DarkGray
Write-Host ""

Set-Location (Join-Path $root 'backend')
& .\.venv\Scripts\python.exe -m uvicorn app.main:app --port $Port
