<#
.SYNOPSIS
    Test-Zero-Cost-Guards - Anti-Paid & Zero-Cost Model Security Audit Gate
.DESCRIPTION
    Runs exhaustive verification to guarantee that no non-free, paid, or spoofed models
    can ever be called by subagent.js or Invoke-Subagent.ps1.
#>

[CmdletBinding()]
param()

$testFile = Join-Path $PSScriptRoot "..\tests\test_zero_cost_subagent.js"

if (-not (Test-Path $testFile)) {
    Write-Error "Test file not found: $testFile"
    exit 1
}

Write-Host "🛡️ Running Zero-Cost Security Gate..." -ForegroundColor Cyan
node $testFile

if ($LASTEXITCODE -ne 0) {
    Write-Host "❌ Zero-Cost Security Gate Failed!" -ForegroundColor Red
    exit 1
}

$unitTest = Join-Path $PSScriptRoot "..\tests\test_subagent_unit.test.js"
$intTest = Join-Path $PSScriptRoot "..\tests\test_subagent_integration.test.js"
$e2eTest = Join-Path $PSScriptRoot "..\tests\test_subagent_e2e.test.js"
$suiteFiles = @($unitTest, $intTest, $e2eTest) | Where-Object { Test-Path $_ }

if ($suiteFiles.Count -gt 0) {
    Write-Host "🧪 Running Subagent Unit, Integration & E2E Tests..." -ForegroundColor Cyan
    node --test @suiteFiles
    if ($LASTEXITCODE -ne 0) {
        Write-Host "❌ Subagent Reliability & Quality Test Suite Failed!" -ForegroundColor Red
        exit 1
    }
}

Write-Host "✅ Zero-Cost Security Gate & Subagent Test Suite Passed (0 paid models reachable)." -ForegroundColor Green
exit 0
