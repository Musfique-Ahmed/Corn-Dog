# check-css-classes.ps1
# Verifies that every CSS class added in Redsign PR 2 exists in
# client/src/styles/global.css. Called by verify-redesign-pr2.bat.
#
# Exits 0 if every class is present, 1 if any is missing.
$ErrorActionPreference = "Stop"
$path = Join-Path $PSScriptRoot "..\client\src\styles\global.css"
$content = Get-Content $path -Raw
$classes = @(
  "sign-in-form",
  "sign-in-dev",
  "sign-in-banners",
  "section-card",
  "tabpanel",
  "first-card-flush",
  "card-stack",
  "card-header",
  "card-title",
  "settings-row",
  "settings-row__label",
  "settings-switch-row",
  "profile-edit",
  "profile-edit__avatar",
  "profile-edit__fields",
  "profile-edit__actions"
)
$missing = @()
foreach ($cls in $classes) {
  $token = "." + $cls
  $count = ($content -split [regex]::Escape($token)).Length - 1
  if ($count -gt 0) {
    Write-Host ("  OK    .{0}" -f $cls) -ForegroundColor Green
  } else {
    Write-Host ("  MISS  .{0}" -f $cls) -ForegroundColor Red
    $missing += $cls
  }
}
if ($missing.Count -gt 0) {
  Write-Host ""
  Write-Host ("Missing {0} CSS class(es): {1}" -f $missing.Count, ($missing -join ", ")) -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 2 CSS classes present." -ForegroundColor Green
exit 0
