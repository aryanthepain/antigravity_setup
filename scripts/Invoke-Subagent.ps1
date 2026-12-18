<#
.SYNOPSIS
  Invoke-Subagent - Asymmetric Worker Subagent Runner for Antigravity (2026)

.DESCRIPTION
  Delegates research, code generation, adversarial review, Notion operations, or log compression
  to strictly zero-cost worker submodels (Groq LPU, Mistral Codestral, Gemini, OpenRouter) to keep
  the primary Orchestrator context lean (<600 tokens).

.EXAMPLE
  pwsh -File .\scripts\Invoke-Subagent.ps1 -Task research -Query "Explain auth flow" -Files "src/auth.ts"
  pwsh -File .\scripts\Invoke-Subagent.ps1 -Task code -Prompt "Add UUID generator" -File "src/utils.ts"
  pwsh -File .\scripts\Invoke-Subagent.ps1 -Task review -Diff
  pwsh -File .\scripts\Invoke-Subagent.ps1 -ListModels -Sort intelligence
#>

[CmdletBinding()]
param(
  [Parameter(Mandatory = $false)]
  [ValidateSet('research', 'explore', 'code', 'patch', 'review', 'adversarial', 'compress', 'logs', 'ask', 'notion', 'usage', 'metrics')]
  [string]$Task = 'ask',

  [Parameter(Mandatory = $false)]
  [string]$Query,

  [Parameter(Mandatory = $false)]
  [string]$Prompt,

  [Parameter(Mandatory = $false)]
  [string]$Files,

  [Parameter(Mandatory = $false)]
  [string]$File,

  [Parameter(Mandatory = $false)]
  [switch]$Diff,

  [Parameter(Mandatory = $false)]
  [ValidateSet('fast', 'code', 'reasoning', 'cheap')]
  [string]$Tier = 'fast',

  [Parameter(Mandatory = $false)]
  [string]$Model,

  [Parameter(Mandatory = $false)]
  [int]$MaxTokens,

  [Parameter(Mandatory = $false)]
  [string]$Provider,

  [Parameter(Mandatory = $false)]
  [ValidateSet('auto', 'groq', 'direct')]
  [string]$Router = 'auto',

  [Parameter(Mandatory = $false)]
  [ValidateSet('intelligence', 'latest', 'recency', 'code', 'coding', 'reasoning', 'review', 'context')]
  [string]$Sort = 'intelligence',

  [Parameter(Mandatory = $false)]
  [int]$MinQuality,

  [Parameter(Mandatory = $false)]
  [int]$TimeoutMs,

  [Parameter(Mandatory = $false)]
  [int]$MaxRetries,

  [Parameter(Mandatory = $false)]
  [int]$CacheTtlSeconds,

  [Parameter(Mandatory = $false)]
  [string]$ApprovalRef,

  [Parameter(Mandatory = $false)]
  [string]$ApproveModel,

  [Parameter(Mandatory = $false)]
  [switch]$DenyApproval,

  [Parameter(Mandatory = $false)]
  [switch]$NonInteractive,

  [Parameter(Mandatory = $false)]
  [switch]$IncludeMeta,

  [Parameter(Mandatory = $false)]
  [ValidateSet('read', 'write')]
  [string]$Mode = 'read',

  [Parameter(Mandatory = $false)]
  [Alias('ConfirmMutation')]
  [switch]$Confirm,

  [Parameter(Mandatory = $false)]
  [string]$Tool,

  [Parameter(Mandatory = $false)]
  [string]$ToolArgs,

  [Parameter(Mandatory = $false)]
  [switch]$ListModels,

  [Parameter(Mandatory = $false)]
  [switch]$RefreshModels,

  [Parameter(Mandatory = $false)]
  [Alias('Metrics')]
  [switch]$Usage,

  [Parameter(Mandatory = $false)]
  [switch]$Json,

  [Parameter(Mandatory = $false)]
  [switch]$Help
)

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$subagentJs = Join-Path $scriptDir "subagent.js"

if (-not (Test-Path $subagentJs)) {
  $subagentJs = Join-Path $env:USERPROFILE ".gemini\config\scripts\subagent.js"
}

if (-not (Test-Path $subagentJs)) {
  Write-Error "subagent.js not found in script directory or ~/.gemini/config/scripts/"
  exit 1
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js ('node') is required on PATH."
  exit 1
}

function Invoke-NodeSubagent([string[]]$NodeArgs) {
  $global:LASTEXITCODE = 0
  & node $subagentJs @NodeArgs
  if ($null -eq $LASTEXITCODE) { exit 1 }
  exit $LASTEXITCODE
}

if ($Help) {
  Invoke-NodeSubagent @("--help")
}

if ($RefreshModels -and -not $ListModels) {
  $argList = @("--refresh-models")
  if ($PSBoundParameters.ContainsKey('TimeoutMs')) { $argList += @("--timeout", "$TimeoutMs") }
  if ($PSBoundParameters.ContainsKey('CacheTtlSeconds')) { $argList += @("--cache-ttl", "$CacheTtlSeconds") }
  if ($Json) { $argList += @("--json") }
  Invoke-NodeSubagent $argList
}

if ($ListModels) {
  $argList = @("--list-models", "--sort", $Sort)
  if ($RefreshModels) { $argList += @("--refresh-models") }
  if ($PSBoundParameters.ContainsKey('Task')) { $argList += @("--task", $Task) }
  if ($PSBoundParameters.ContainsKey('Provider') -and $Provider) { $argList += @("--provider", $Provider) }
  if ($PSBoundParameters.ContainsKey('MinQuality')) { $argList += @("--min-quality", "$MinQuality") }
  if ($PSBoundParameters.ContainsKey('TimeoutMs')) { $argList += @("--timeout", "$TimeoutMs") }
  if ($PSBoundParameters.ContainsKey('CacheTtlSeconds')) { $argList += @("--cache-ttl", "$CacheTtlSeconds") }
  if ($IncludeMeta) { $argList += @("--include-meta") }
  if ($Json) { $argList += @("--json") }
  Invoke-NodeSubagent $argList
}

if ($Usage) {
  $argList = @("--usage")
  if ($PSBoundParameters.ContainsKey('TimeoutMs')) { $argList += @("--timeout", "$TimeoutMs") }
  if ($Json) { $argList += @("--json") }
  Invoke-NodeSubagent $argList
}

$argList = @("--task", $Task)

if ($PSBoundParameters.ContainsKey('Query') -and $Query) { $argList += @("--query", $Query) }
if ($PSBoundParameters.ContainsKey('Prompt') -and $Prompt) { $argList += @("--prompt", $Prompt) }
if ($PSBoundParameters.ContainsKey('Files') -and $Files) { $argList += @("--files", $Files) }
if ($PSBoundParameters.ContainsKey('File') -and $File) { $argList += @("--file", $File) }
if ($Diff) { $argList += @("--diff") }
if ($PSBoundParameters.ContainsKey('Tier') -or $Tier) { $argList += @("--tier", $Tier) }
if ($PSBoundParameters.ContainsKey('Model') -and $Model) { $argList += @("--model", $Model) }
if ($PSBoundParameters.ContainsKey('MaxTokens')) { $argList += @("--max-tokens", "$MaxTokens") }
if ($PSBoundParameters.ContainsKey('Provider') -and $Provider) { $argList += @("--provider", $Provider) }
if ($PSBoundParameters.ContainsKey('Router') -or $Router) { $argList += @("--router", $Router) }
if ($PSBoundParameters.ContainsKey('Sort') -or $Sort) { $argList += @("--sort", $Sort) }
if ($PSBoundParameters.ContainsKey('MinQuality')) { $argList += @("--min-quality", "$MinQuality") }
if ($PSBoundParameters.ContainsKey('TimeoutMs')) { $argList += @("--timeout", "$TimeoutMs") }
if ($PSBoundParameters.ContainsKey('MaxRetries')) { $argList += @("--max-retries", "$MaxRetries") }
if ($PSBoundParameters.ContainsKey('CacheTtlSeconds')) { $argList += @("--cache-ttl", "$CacheTtlSeconds") }
if ($PSBoundParameters.ContainsKey('ApprovalRef') -and $ApprovalRef) { $argList += @("--approval-ref", $ApprovalRef) }
if ($PSBoundParameters.ContainsKey('ApproveModel') -and $ApproveModel) { $argList += @("--approve-model", $ApproveModel) }
if ($DenyApproval) { $argList += @("--deny-approval") }
if ($NonInteractive) { $argList += @("--non-interactive") }
if ($IncludeMeta) { $argList += @("--include-meta") }
if ($PSBoundParameters.ContainsKey('Mode')) { $argList += @("--mode", $Mode) }
if ($Confirm) { $argList += @("--confirm") }
if ($PSBoundParameters.ContainsKey('Tool') -and $Tool) { $argList += @("--tool", $Tool) }
if ($PSBoundParameters.ContainsKey('ToolArgs') -and $ToolArgs) { $argList += @("--tool-args", $ToolArgs) }
if ($Json) { $argList += @("--json") }

Invoke-NodeSubagent $argList
