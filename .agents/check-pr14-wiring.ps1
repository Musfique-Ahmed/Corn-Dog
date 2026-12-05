# check-pr14-wiring.ps1
# Verifies PR 14's --text-tertiary token bump from #9C8776 to #7C6754
# (which raises the contrast against --bg from 3.32:1 to 4.96:1, passing
# WCAG AA body-text threshold of 4.5:1).

$ErrorActionPreference = "Stop"
$fail = $false

$css = Join-Path $PSScriptRoot "..\client\src\styles\global.css"
$cssContent = Get-Content $css -Raw

Write-Host "  [1/3] --text-tertiary token is the new darker value" -ForegroundColor Cyan
if ($cssContent -match "--text-tertiary:\s*#7C6754") {
  Write-Host "    OK    --text-tertiary is #7C6754" -ForegroundColor Green
} else {
  Write-Host "    MISS  --text-tertiary is not #7C6754" -ForegroundColor Red
  $fail = $true
}

Write-Host ""
Write-Host "  [2/3] old #9C8776 value is gone" -ForegroundColor Cyan
if ($cssContent -match "#9C8776") {
  Write-Host "    MISS  old #9C8776 still appears in global.css" -ForegroundColor Red
  $fail = $true
} else {
  Write-Host "    OK    #9C8776 has been removed" -ForegroundColor Green
}

Write-Host ""
Write-Host "  [3/3] no hard-coded color: #9C8776 (or 9c8776 lowercase) anywhere in CSS" -ForegroundColor Cyan
$hardcodedPattern = "color\s*:\s*#?9[Cc]8776"
if ($cssContent -match $hardcodedPattern) {
  Write-Host "    MISS  hard-coded color matching the old value present" -ForegroundColor Red
  $fail = $true
} else {
  Write-Host "    OK    no hard-coded fallback to the old color" -ForegroundColor Green
}

if ($fail) {
  Write-Host ""
  Write-Host "PR 14 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 14 wiring checks passed." -ForegroundColor Green
exit 0