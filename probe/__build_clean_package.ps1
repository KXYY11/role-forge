[CmdletBinding()]
param(
  # 便携包要内嵌一个 Node 运行时。留空时按 PATH 找 node；
  # 也可以直接给目录：-NodeHome '<node-dir>'（该目录下应有 bin\node.exe 与 LICENSE）。
  [string]$NodeHome = $env:ROLEFORGE_NODE_HOME,
  # 输出根目录，留空＝与本仓库同级的 role-forge-share。
  [string]$OutRoot = $env:ROLEFORGE_OUT_ROOT
)
$ErrorActionPreference = 'Stop'
$Source = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $OutRoot) { $OutRoot = Join-Path (Split-Path $Source -Parent) 'role-forge-share' }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$buildDir = Join-Path $OutRoot "build-$stamp"
$stage = Join-Path $buildDir 'role-forge'
$zipPath = Join-Path $OutRoot "role-forge-friends-$stamp.zip"

if (Test-Path -LiteralPath $OutRoot) {
  $marker = Join-Path $OutRoot '.role-forge-build-root.json'
  if (-not (Test-Path -LiteralPath $marker)) { throw "输出目录已存在但没有构建标记，拒绝继续：$OutRoot" }
} else {
  New-Item -ItemType Directory -Path $OutRoot | Out-Null
  @{ kind = 'role-forge-clean-build-root'; createdAt = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $OutRoot '.role-forge-build-root.json') -Encoding utf8
}
if (Test-Path -LiteralPath $buildDir) { throw "唯一构建目录已存在：$buildDir" }
New-Item -ItemType Directory -Path $stage | Out-Null

$files = @(
  'server.mjs', 'README.md',
  'lib\conf.mjs', 'lib\store.mjs', 'lib\render.mjs', 'lib\templates.mjs', 'lib\ai.mjs', 'lib\ai-edit.mjs',
  'public\index.html', 'public\app.js', 'public\styles.css', 'public\help.html', 'public\help.css'
)
$files += Get-ChildItem -LiteralPath (Join-Path $Source 'templates') -File | Where-Object { $_.Extension -in '.json', '.md' } | ForEach-Object { 'templates\' + $_.Name }
foreach ($rel in $files) {
  $target = Join-Path $stage $rel
  New-Item -ItemType Directory -Path (Split-Path $target -Parent) -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $Source $rel) -Destination $target
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '__portable_launch.cmd') -Destination (Join-Path $stage '启动.cmd')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '__portable_README.txt') -Destination (Join-Path $stage '先看我.txt')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '__package_README.md') -Destination (Join-Path $stage 'README.md') -Force
New-Item -ItemType Directory -Path (Join-Path $stage 'cards'), (Join-Path $stage 'exports') | Out-Null

if (-not $NodeHome) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { $NodeHome = Split-Path (Split-Path $cmd.Source -Parent) -Parent }
}
if (-not $NodeHome -or -not (Test-Path -LiteralPath (Join-Path $NodeHome 'bin\node.exe'))) {
  throw "找不到 Node 运行时。用 -NodeHome 指向含 bin\node.exe 的目录，或设环境变量 ROLEFORGE_NODE_HOME。当前值：'$NodeHome'"
}
$nodeHome = (Resolve-Path -LiteralPath $NodeHome).Path
$runtimeDir = Join-Path $stage 'runtime\node'
New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $nodeHome 'bin\node.exe') -Destination (Join-Path $runtimeDir 'node.exe')
Copy-Item -LiteralPath (Join-Path $nodeHome 'LICENSE') -Destination (Join-Path $runtimeDir 'LICENSE')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '__pick_port.cjs') -Destination (Join-Path $stage 'runtime\pick-port.cjs')
$nodeVersion = & (Join-Path $runtimeDir 'node.exe') --version
if ($LASTEXITCODE -ne 0 -or $nodeVersion -ne 'v24.21.0') { throw "内置 Node 自检失败：$nodeVersion" }

$build = [ordered]@{
  kind = 'role-forge-clean-package'
  audience = 'acquaintance-test'
  builtAt = (Get-Date).ToString('o')
  node = $nodeVersion
  templates = 12
  privateDataIncluded = $false
}
$build | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $stage 'BUILD-INFO.json') -Encoding utf8

# 只验文本载荷；node.exe 是官方运行时二进制，不做误报式字符串扫描。
$textExt = @('.mjs', '.js', '.cjs', '.css', '.html', '.json', '.md', '.txt', '.cmd')
$textFiles = Get-ChildItem -LiteralPath $stage -Recurse -File | Where-Object { $_.Extension -in $textExt }
$patterns = @(
  '[A-Za-z]:\\', '示例卡', 'sk-[A-Za-z0-9_-]{8,}', 'Bearer\s+[A-Za-z0-9_-]{12,}',
  '__probe_', '__mock_', 'server\.out\.log', 'mock\.out\.log'
)
if ($env:USERNAME) { $patterns += [regex]::Escape($env:USERNAME) }
$hits = @()
foreach ($f in $textFiles) {
  $text = [IO.File]::ReadAllText($f.FullName)
  foreach ($p in $patterns) {
    if ([regex]::IsMatch($text, $p)) { $hits += [PSCustomObject]@{ File = $f.FullName.Substring($stage.Length + 1); Pattern = $p } }
  }
}
# 已保存的 API 地址和密钥作为精确值额外扫描，绝不输出原值。
$apiPath = Join-Path $Source 'api.local.json'
if (Test-Path -LiteralPath $apiPath) {
  $api = Get-Content -LiteralPath $apiPath -Raw | ConvertFrom-Json
  foreach ($value in @($api.apiKey, $api.baseUrl)) {
    if ($value -is [string] -and $value.Length -ge 8) {
      foreach ($f in $textFiles) {
        if ([IO.File]::ReadAllText($f.FullName).IndexOf($value, [StringComparison]::Ordinal) -ge 0) {
          $hits += [PSCustomObject]@{ File = $f.FullName.Substring($stage.Length + 1); Pattern = 'exact-private-api-value' }
        }
      }
    }
  }
}
if ($hits.Count) { $hits | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $buildDir 'privacy-hits.json') -Encoding utf8; throw "隐私扫描命中 $($hits.Count) 项，详见构建目录 privacy-hits.json" }
if (Test-Path -LiteralPath (Join-Path $stage 'api.local.json')) { throw '包里出现 api.local.json' }
if ((Get-ChildItem -LiteralPath (Join-Path $stage 'cards'), (Join-Path $stage 'exports') -Recurse -Force | Measure-Object).Count -ne 0) { throw 'cards/exports 不是空目录' }
if ((Get-ChildItem -LiteralPath (Join-Path $stage 'templates') -Filter '*.json' -File).Count -ne 12) { throw '模板数不是 12' }

$manifestLines = Get-ChildItem -LiteralPath $stage -Recurse -File | Sort-Object FullName | ForEach-Object {
  $rel = $_.FullName.Substring($stage.Length + 1).Replace('\', '/')
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant()
  "$hash  $rel"
}
Set-Content -LiteralPath (Join-Path $stage 'MANIFEST.sha256.txt') -Value $manifestLines -Encoding utf8

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open($zipPath, [IO.Compression.ZipArchiveMode]::Create)
try {
  $dirs = Get-ChildItem -LiteralPath $stage -Recurse -Directory | Where-Object { -not (Get-ChildItem -LiteralPath $_.FullName -Force | Select-Object -First 1) }
  foreach ($d in $dirs) {
    $rel = 'role-forge/' + $d.FullName.Substring($stage.Length + 1).Replace('\', '/') + '/'
    $zip.CreateEntry($rel) | Out-Null
  }
  foreach ($f in Get-ChildItem -LiteralPath $stage -Recurse -File) {
    $rel = 'role-forge/' + $f.FullName.Substring($stage.Length + 1).Replace('\', '/')
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $rel, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally { $zip.Dispose() }

$read = [IO.Compression.ZipFile]::OpenRead($zipPath)
try {
  $entries = @($read.Entries | ForEach-Object FullName)
  foreach ($required in @('role-forge/启动.cmd', 'role-forge/runtime/node/node.exe', 'role-forge/cards/', 'role-forge/exports/', 'role-forge/templates/SOURCES.md')) {
    if ($required -notin $entries) { throw "ZIP 缺条目：$required" }
  }
  if ($entries | Where-Object { $_ -match '(^|/)(api\.local\.json|probe|exports/[^/]+|cards/[^/]+)' }) { throw 'ZIP 条目包含禁止内容' }
  $entryCount = $entries.Count
} finally { $read.Dispose() }

[PSCustomObject]@{
  Zip = $zipPath
  Bytes = (Get-Item -LiteralPath $zipPath).Length
  SHA256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash
  Stage = $stage
  Files = (Get-ChildItem -LiteralPath $stage -Recurse -File).Count
  ZipEntries = $entryCount
  Templates = 12
  PrivacyHits = 0
  Node = $nodeVersion
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $buildDir 'build-result.json') -Encoding utf8
Get-Content -LiteralPath (Join-Path $buildDir 'build-result.json') -Raw
