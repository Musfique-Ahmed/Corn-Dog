# check-pr16-wiring.ps1
# Verifies PR 16's keyboard-order fixes: composer aria-labels,
# intelligence-panel landmark, and per-resource chip remove labels.

$ErrorActionPreference = "Stop"
$fail = $false

$composer = Join-Path $PSScriptRoot "..\client\src\components\chat\Composer.tsx"
$panel    = Join-Path $PSScriptRoot "..\client\src\components\intelligence\IntelligencePanel.tsx"

$composerContent = Get-Content $composer -Raw
$panelContent = Get-Content $panel -Raw

Write-Host "  [1/4] Composer has aria-labels on textarea + send/stop" -ForegroundColor Cyan
$composerChecks = @(
  @{ Name = "textarea aria-label";  Pattern = 'aria-label\s*=\s*[{\x22]?\s*Message\s*[}\x22]?' },
  @{ Name = "send button label";    Pattern = 'aria-label\s*=\s*[{\x22][^}\x22]*[Ss]end[^}\x22]*[}\x22]' },
  @{ Name = "stop button label";    Pattern = 'aria-label\s*=\s*[{\x22][^}\x22]*[Ss]top[^}\x22]*[}\x22]' }
)
foreach ($c in $composerChecks) {
  if ($composerContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

Write-Host ""
Write-Host "  [2/4] Composer no longer has a focusable disabled button" -ForegroundColor Cyan
# A disabled <button> in the composer is the regression we want to
# catch. Look for a <button ... disabled ...> in the composer file.
if ($composerContent -match "<button[\s\S]{0,80}disabled[\s\S]{0,80}>") {
  Write-Host "    MISS  Composer still has a <button disabled>" -ForegroundColor Red
  $fail = $true
} else {
  Write-Host "    OK    no <button disabled> in Composer" -ForegroundColor Green
}

Write-Host ""
Write-Host "  [3/4] IntelligencePanel aside has aria-label + tabIndex=-1" -ForegroundColor Cyan
$panelChecks = @(
  @{ Name = "aria-label on aside";     Pattern = 'aria-label\s*=\s*[{\x22]Intelligence panel[}\x22]' },
  @{ Name = "tabIndex={-1} on aside";  Pattern = "tabIndex\s*=\s*\{-1\}" }
)
foreach ($c in $panelChecks) {
  if ($panelContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

Write-Host ""
Write-Host "  [4/4] Chip remove buttons each carry a per-resource aria-label" -ForegroundColor Cyan
# Look for the templated pattern: `Remove ${...}` or `Remove ...`
if ($panelContent -match "aria-label\s*=\s*[{\x22]\s*Remove\s*\$\{") {
  Write-Host "    OK    per-resource Remove aria-label template present" -ForegroundColor Green
} elseif ($panelContent -match 'aria-label\s*=\s*[{\x22]\s*Remove\s+') {
  Write-Host "    OK    per-resource Remove aria-label present" -ForegroundColor Green
} else {
  Write-Host "    MISS  no per-resource Remove aria-label found" -ForegroundColor Red
  $fail = $true
}

if ($fail) {
  Write-Host ""
  Write-Host "PR 16 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 16 wiring checks passed." -ForegroundColor Green
exit 0