param([switch]$SkipSidecar, [switch]$DirOnly)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root

$dotnet = (Get-Command dotnet -ErrorAction SilentlyContinue).Source
if (-not $dotnet) { $dotnet = Join-Path $env:USERPROFILE '.dotnet\dotnet.exe' }
if (-not (Test-Path -LiteralPath $dotnet)) { throw 'Missing .NET 9 SDK (dotnet.exe).' }

$nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $nodeExe) { throw 'Missing node.exe on PATH.' }

$pkg = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = [string]$pkg.version
if (-not $version) { throw 'Missing version in package.json' }

Write-Host "==> Building Native C# Avalonia Studio v$version (Zero Electron)" -ForegroundColor Cyan

# 1. Verify bundled AI models & FFmpeg runtime
foreach ($required in @(
  'runtime\audio\rmvpe_int8.onnx',
  'runtime\audio\yamnet.tflite',
  'runtime\ffmpeg\ffmpeg.exe',
  'runtime\ffmpeg\ffprobe.exe',
  'runtime\model\small\model.bin',
  'runtime\model\semantic\model_quantized.onnx',
  'runtime\model\semantic\tokenizer.json'
)) {
  if (-not (Test-Path -LiteralPath (Join-Path $root $required))) {
    throw "Missing required offline runtime file: $required"
  }
}

if (-not $SkipSidecar) {
  $pyinstaller = Join-Path $root '.venv\Scripts\pyinstaller.exe'
  if (-not (Test-Path -LiteralPath $pyinstaller)) { throw 'Missing PyInstaller in .venv.' }
  & $pyinstaller --noconfirm --clean --onedir --collect-data faster_whisper --hidden-import tokenizers --hidden-import onnxruntime --hidden-import numpy --add-data ((Join-Path $root 'tools\vocal-detector.py') + ';sidecar_scripts') --add-data ((Join-Path $root 'tools\semantic-embedder.py') + ';sidecar_scripts') --name bgm-transcriber --specpath (Join-Path $root 'build\pyinstaller') --distpath (Join-Path $root 'runtime\transcriber') --workpath (Join-Path $root 'build\pyinstaller') (Join-Path $root 'tools\transcribe.py')
  if ($LASTEXITCODE -ne 0) { throw "Sidecar build failed (exit code $LASTEXITCODE)" }
}

$sidecarExe = Join-Path $root 'runtime\transcriber\bgm-transcriber\bgm-transcriber.exe'
if (-not (Test-Path -LiteralPath $sidecarExe)) { throw 'Missing bgm-transcriber.exe sidecar.' }

# 2. Publish self-contained .NET 9 Avalonia app (no .NET runtime needed on user machine)
$stageDir = Join-Path $root 'release\native-unpacked'
if (Test-Path -LiteralPath $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

& $dotnet publish (Join-Path $root 'native-ui-cs\BgmStudio.csproj') `
  -c Release -r win-x64 --self-contained true `
  -p:PublishSingleFile=false `
  -p:DebugType=none -p:DebugSymbols=false `
  -p:Version=$version `
  -o $stageDir
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed (exit code $LASTEXITCODE)" }

# Remove non-Windows or unused LibVLC architectures to save disk space
$libvlcRoot = Join-Path $stageDir 'libvlc'
if (Test-Path -LiteralPath $libvlcRoot) {
  Get-ChildItem -LiteralPath $libvlcRoot -Directory | Where-Object { $_.Name -ne 'win-x64' } | Remove-Item -Recurse -Force
}

# 3. Copy minimal Node.js headless backend (zero Electron / zero node_modules needed)
$backendDir = Join-Path $stageDir 'backend'
New-Item -ItemType Directory -Force -Path (Join-Path $backendDir 'desktop\backend') | Out-Null
Copy-Item -LiteralPath (Join-Path $root 'src') -Destination (Join-Path $backendDir 'src') -Recurse -Force
Copy-Item -LiteralPath (Join-Path $root 'desktop\backend\batch-service.js') -Destination (Join-Path $backendDir 'desktop\backend\batch-service.js') -Force
Copy-Item -LiteralPath (Join-Path $root 'desktop\backend\rpc-bridge.js') -Destination (Join-Path $backendDir 'desktop\backend\rpc-bridge.js') -Force
Copy-Item -LiteralPath (Join-Path $root 'package.json') -Destination (Join-Path $backendDir 'package.json') -Force

# 4. Copy offline runtime bundle (portable node.exe + ffmpeg + transcriber + models)
$runtimeOut = Join-Path $stageDir 'runtime'
New-Item -ItemType Directory -Force -Path (Join-Path $runtimeOut 'node') | Out-Null
Copy-Item -LiteralPath $nodeExe -Destination (Join-Path $runtimeOut 'node\node.exe') -Force
Copy-Item -LiteralPath (Join-Path $root 'runtime\ffmpeg') -Destination (Join-Path $runtimeOut 'ffmpeg') -Recurse -Force
Copy-Item -LiteralPath (Join-Path $root 'runtime\audio') -Destination (Join-Path $runtimeOut 'audio') -Recurse -Force
Copy-Item -LiteralPath (Join-Path $root 'runtime\model') -Destination (Join-Path $runtimeOut 'model') -Recurse -Force
Copy-Item -LiteralPath (Join-Path $root 'runtime\transcriber\bgm-transcriber') -Destination (Join-Path $runtimeOut 'transcriber') -Recurse -Force

# Licenses
$licOut = Join-Path $stageDir 'licenses'
New-Item -ItemType Directory -Force -Path $licOut | Out-Null
foreach ($licFile in @('LICENSE', 'THIRD_PARTY_NOTICES.md')) {
  $p = Join-Path $root $licFile
  if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $licOut $licFile) -Force }
}
if (Test-Path -LiteralPath (Join-Path $root 'licenses')) {
  Copy-Item -LiteralPath (Join-Path $root 'licenses\*') -Destination $licOut -Recurse -Force
}

Write-Host "==> Staged standalone app at: $stageDir" -ForegroundColor Green
if ($DirOnly) { exit 0 }

# 5. Compile legacy-upgrade-compatible NSIS installer using cached makensis.exe
$makensis = (Get-Command makensis.exe -ErrorAction SilentlyContinue).Source
if (-not $makensis) {
  $makensis = Get-ChildItem "$env:LOCALAPPDATA\electron-builder\Cache" -Recurse -Filter makensis.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $makensis) { throw 'Cannot find makensis.exe (neither on PATH nor in electron-builder cache).' }

$installerName = "short-drama-bgm-setup-$version.exe"
$installerOut = Join-Path $root "release\$installerName"
$appIcon = Join-Path $root 'native-ui-cs\Assets\app.ico'
if (-not (Test-Path -LiteralPath $appIcon)) { throw "Missing application icon: $appIcon" }
if (Test-Path -LiteralPath $installerOut) { Remove-Item -LiteralPath $installerOut -Force }

Write-Host "==> Compiling NSIS installer via $makensis ..." -ForegroundColor Cyan
& $makensis /INPUTCHARSET UTF8 `
  "/DAPP_VERSION=$version" `
  "/DSTAGE_DIR=$stageDir" `
  "/DOUT_FILE=$installerOut" `
  "/DAPP_ICON=$appIcon" `
  (Join-Path $root 'tools\installer-native.nsi')
if ($LASTEXITCODE -ne 0) { throw "NSIS build failed (exit code $LASTEXITCODE)" }

# 6. Generate latest.yml compatible with legacy electron-updater AND new native updater
$installerInfo = Get-Item -LiteralPath $installerOut
$stream = [IO.File]::OpenRead($installerOut)
$sha = [Security.Cryptography.SHA512]::Create()
try { $sha512 = [Convert]::ToBase64String($sha.ComputeHash($stream)) }
finally { $stream.Dispose(); $sha.Dispose() }

$releaseDate = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
$latestYml = "version: $version`nfiles:`n  - url: $installerName`n    sha512: $sha512`n    size: $($installerInfo.Length)`npath: $installerName`nsha512: $sha512`nreleaseDate: '$releaseDate'`n"
[IO.File]::WriteAllText((Join-Path $root 'release\latest.yml'), $latestYml, [Text.UTF8Encoding]::new($false))

$sizeMb = [Math]::Round($installerInfo.Length / 1MB, 1)
Write-Host "==> Built installer: $installerOut ($sizeMb MB)" -ForegroundColor Green
Write-Host "==> Updated release\latest.yml (compatible with v0.3/v0.4 electron-updater & v0.5 native updater)" -ForegroundColor Green
