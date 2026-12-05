[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Zip)
$ErrorActionPreference = 'Stop'
$Zip = (Resolve-Path -LiteralPath $Zip).Path
$OutRoot = Split-Path $Zip -Parent
$verifyDir = Join-Path $OutRoot ('verify-' + [IO.Path]::GetFileNameWithoutExtension($Zip) + '-' + (Get-Date -Format 'HHmmss'))
if (Test-Path -LiteralPath $verifyDir) { throw "Verification directory already exists: $verifyDir" }
New-Item -ItemType Directory -Path $verifyDir | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($Zip, $verifyDir)
$root = Join-Path $verifyDir 'role-forge'
if (-not (Test-Path -LiteralPath (Join-Path $root 'server.mjs'))) { throw 'Extracted server.mjs missing' }
if (Test-Path -LiteralPath (Join-Path $root 'api.local.json')) { throw 'Extracted API config exists' }
if ((Get-ChildItem -LiteralPath (Join-Path $root 'cards'),(Join-Path $root 'exports') -Recurse -Force | Measure-Object).Count -ne 0) { throw 'Extracted data directories are not empty' }
$node = Join-Path $root 'runtime\node\node.exe'
if ((& $node --version) -ne 'v24.21.0') { throw 'Bundled Node failed after extraction' }

$env:ROLEFORGE_NO_BROWSER = '1'
$launcher = Join-Path $root '启动.cmd'
Start-Process -FilePath $env:ComSpec -ArgumentList @('/c', ('"{0}"' -f $launcher)) -WindowStyle Hidden
Remove-Item Env:\ROLEFORGE_NO_BROWSER
$proc = $null
$deadline = (Get-Date).AddSeconds(30)
do {
  Start-Sleep -Milliseconds 400
  $proc = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.ExecutablePath -eq $node } | Select-Object -First 1
} while (-not $proc -and (Get-Date) -lt $deadline)
if (-not $proc) { throw 'Extracted launcher did not start its bundled Node process' }
$conn = $null
$deadline = (Get-Date).AddSeconds(20)
do {
  Start-Sleep -Milliseconds 300
  $conn = Get-NetTCPConnection -State Listen -OwningProcess $proc.ProcessId -ErrorAction SilentlyContinue | Select-Object -First 1
} while (-not $conn -and (Get-Date) -lt $deadline)
if (-not $conn) { throw 'Bundled Node has no listening port' }
$port = $conn.LocalPort
if ($port -lt 7810 -or $port -gt 7830) { throw "Unexpected port $port" }
$base = "http://127.0.0.1:$port"
function Get-Api([string]$p) { Invoke-RestMethod -Uri ($base + $p) -TimeoutSec 10 }
function Post-Api([string]$p, $body) { Invoke-RestMethod -Method Post -Uri ($base + $p) -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 20 -Compress))) -TimeoutSec 15 }

$state = Get-Api '/api/state'
if (-not $state.ok -or $state.appHome -ne $root -or $state.cards.Count -ne 0 -or $state.templates.Count -ne 12) { throw 'Initial extracted state is not clean or rooted in extraction directory' }
$config = Get-Api '/api/api-config'
if ($config.baseUrl -or $config.model -or $config.hasKey) { throw 'Extracted API settings are not empty' }
$helpText = Invoke-RestMethod -Uri ($base + '/help') -TimeoutSec 10
if ([string]$helpText -notmatch '模板库') { throw 'Extracted help page failed' }
$homeText = Invoke-RestMethod -Uri ($base + '/') -TimeoutSec 10
if ([string]$homeText -notmatch 'templateGallery') { throw 'Extracted card gallery markup missing' }

$created = @()
foreach ($t in $state.templates) {
  $name = '便携验收-' + $t.id
  $out = Post-Api '/api/card/create' @{ name = $name; templateId = $t.id }
  if (-not $out.ok -or $out.rev -ne 'rev-001') { throw "Template create failed: $($t.id)" }
  $created += $t.id
}
$slug = '便携验收-friend'
$detail = Get-Api ('/api/card?slug=' + [uri]::EscapeDataString($slug))
$detail.card.blocks[0].body = '便携包解压验收身份'
$save = Post-Api '/api/card/save' @{ slug = $slug; card = $detail.card; note = '便携验收保存' }
if (-not $save.ok -or $save.rev -ne 'rev-002') { throw 'Save rev-002 failed' }
$restore = Post-Api '/api/card/restore' @{ slug = $slug; rev = 'rev-001' }
if (-not $restore.ok -or $restore.rev -ne 'rev-003') { throw 'Rollback rev-003 failed' }
$after = Get-Api ('/api/card?slug=' + [uri]::EscapeDataString($slug))
if ($after.revs.Count -ne 3 -or $after.card.blocks[0].body -ne '') { throw 'Rollback content/history mismatch' }
$json = Post-Api '/api/export' @{ slug = $slug; format = 'json' }
$md = Post-Api '/api/export' @{ slug = $slug; format = 'md' }
if (-not $json.ok -or -not $md.ok) { throw 'Export API failed' }
$exportPath = Join-Path $root 'exports\便携验收-friend.json'
$export = [IO.File]::ReadAllText($exportPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
if ($export.schema -ne 'role-forge/1' -or $export.PSObject.Properties.Name -contains 'apiKey') { throw 'Exported JSON shape is wrong' }
if (-not (Test-Path -LiteralPath (Join-Path $root 'exports\便携验收-friend.md'))) { throw 'Markdown export missing' }

$result = [PSCustomObject]@{
  Zip = $Zip
  ExtractRoot = $root
  Pid = $proc.ProcessId
  Port = $port
  Url = $base
  InitialCards = 0
  TemplatesCreated = $created.Count
  SaveRev = $save.rev
  RollbackRev = $restore.rev
  RevisionsAfterRollback = $after.revs.Count
  JsonExport = $true
  MarkdownExport = $true
  HelpHttp = 200
  LauncherUsed = $true
  BundledNodeUsed = $true
}
$result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $OutRoot 'latest-verification.json') -Encoding utf8
$result | ConvertTo-Json
