param(
    [string]$CliProjectPath = (Split-Path $PSScriptRoot -Parent),
    # Generate and check everything, but leave the repository untouched.
    [switch]$PreflightOnly
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$master = Join-Path $repo 'assets\branding\landrop-icon.png'
$output = Join-Path ([System.IO.Path]::GetTempPath()) ('landrop-icons-' + [guid]::NewGuid().ToString('N'))
$androidRes = Join-Path $repo 'src-tauri\gen\android\app\src\main\res'
$desktopFiles = @('32x32.png', '64x64.png', '128x128.png', '128x128@2x.png', 'icon.png', 'icon.ico', 'icon.icns')
# android:icon="@mipmap/ic_launcher" is the only launcher bitmap the app uses.
# Android 8 and later resolve it to LanDrop's own adaptive vector layers, so the
# round and foreground bitmaps the generator also emits are not copied.
$androidIcon = 'ic_launcher.png'
$androidDensities = [ordered]@{ mdpi = 1; hdpi = 1.5; xhdpi = 2; xxhdpi = 3; xxxhdpi = 4 }

function Invoke-Pnpm {
    # Run this project's pinned pnpm on Windows. -CommandType Application skips
    # pnpm.ps1, which an execution policy can block. Without a pnpm on PATH,
    # fall back to npx with the exact release from package.json, as start.bat does.
    $pnpm = Get-Command pnpm -CommandType Application -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension -in '.exe', '.cmd' } | Select-Object -First 1
    if ($pnpm) {
        & $pnpm.Source @args
    } else {
        $package = Get-Content -Raw -LiteralPath (Join-Path $CliProjectPath 'package.json') | ConvertFrom-Json
        if ($package.packageManager -notmatch '^pnpm@\d+\.\d+\.\d+$') {
            throw 'package.json must declare packageManager as pnpm@version.'
        }
        & npx.cmd --yes $package.packageManager @args
    }
}

function Assert-SquareImage([string]$Path, [int]$Size) {
    if (-not (Test-Path -LiteralPath $Path)) { throw "Missing generated icon: $Path" }
    $bitmap = [System.Drawing.Bitmap]::new($Path)
    try {
        if ($bitmap.Width -ne $Size -or $bitmap.Height -ne $Size) {
            throw "Expected ${Size}px, found $($bitmap.Width)x$($bitmap.Height): $Path"
        }
    } finally { $bitmap.Dispose() }
}

Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Bitmap]::new($master)
try {
    if ($image.Width -ne $image.Height -or $image.Width -lt 512) {
        throw 'The icon master must be square and at least 512 pixels wide.'
    }
    if ($image.GetPixel(0, 0).A -ne 0) {
        throw 'The icon master must have genuinely transparent rounded corners.'
    }
} finally {
    $image.Dispose()
}

# Use Windows Node and this project's installed, pinned Tauri CLI. Never download
# an unpinned generator or mix Windows and WSL dependency trees.
Push-Location $CliProjectPath
try {
    Invoke-Pnpm exec tauri icon $master --output $output
    if ($LASTEXITCODE -ne 0) { throw "Tauri icon generation failed: $LASTEXITCODE" }
} finally {
    Pop-Location
}

# Preflight every expected output before replacing any repository asset.
foreach ($name in $desktopFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $output $name))) { throw "Missing generated icon: $name" }
}
Assert-SquareImage (Join-Path $output '128x128.png') 128
# Tauri CLI before 2.12.0 emitted 49px instead of 72px at hdpi
# (https://github.com/tauri-apps/tauri/pull/16101). The pinned CLI is fixed; this
# check keeps a regression from reaching the repository.
foreach ($density in $androidDensities.Keys) {
    $generated = Join-Path $output "android\mipmap-$density\$androidIcon"
    Assert-SquareImage $generated ([int](48 * $androidDensities[$density]))
}

if ($PreflightOnly) {
    Write-Output "Preflight passed; the repository was not changed. Generated files: $output"
    return
}

# Update only existing branding assets; native project configuration, signing,
# themes and the adaptive-icon XML are left alone.
foreach ($name in $desktopFiles) {
    Copy-Item -LiteralPath (Join-Path $output $name) -Destination (Join-Path $repo "src-tauri\icons\$name") -Force
}
Copy-Item -LiteralPath (Join-Path $output '128x128.png') -Destination (Join-Path $repo 'public\app-icon.png') -Force
foreach ($density in $androidDensities.Keys) {
    Copy-Item -LiteralPath (Join-Path $output "android\mipmap-$density\$androidIcon") `
        -Destination (Join-Path $androidRes "mipmap-$density\$androidIcon") -Force
}
Write-Output "Updated desktop, in-app, notification, and Android launcher assets from $master"
Write-Output "Generated intermediate files retained at $output"
