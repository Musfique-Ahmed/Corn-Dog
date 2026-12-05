# check-pr7-wiring.ps1
# Verifies that PR 7's density-aware search input work landed in the
# right places. Called by verify-redesign-pr7.bat.
#
# Exits 0 if everything passes, 1 if any check fails.

$ErrorActionPreference = "Stop"
$fail = $false

# --- Check 1: Sidebar wires the compact class -----------------------------
$sidebarPath = Join-Path $PSScriptRoot "..\client\src\components\sidebar\Sidebar.tsx"
$sidebarContent = Get-Content $sidebarPath -Raw
Write-Host "  [1/3] Sidebar wires sidebar-search--compact class" -ForegroundColor Cyan
$sidebarChecks = @(
  @{ Name = "compact className";   Pattern = "sidebar-search\s+sidebar-search--compact" },
  @{ Name = "default className";   Pattern = "'sidebar-search'" },
  @{ Name = "data-density on wrapper"; Pattern = "data-density=\{density\}" }
)
foreach ($c in $sidebarChecks) {
  if ($sidebarContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 2: global.css has the compact search rules --------------------
$cssPath = Join-Path $PSScriptRoot "..\client\src\styles\global.css"
$cssContent = Get-Content $cssPath -Raw
Write-Host ""
Write-Host "  [2/3] global.css has .sidebar-search--compact rules" -ForegroundColor Cyan
$cssChecks = @(
  @{ Name = "compact padding";      Pattern = "padding:\s*4px\s*8px" },
  @{ Name = "compact margin";       Pattern = "margin:\s*2px\s*10px\s*4px" },
  @{ Name = "compact input font";   Pattern = "\.sidebar-search--compact\s+input\s*\{[^}]*font-size:\s*12px" }
)
foreach ($c in $cssChecks) {
  if ($cssContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 3: the three compact surfaces (NavRow, ChatListItem, search) ---
# are all in place — sanity check that this PR didn't regress the others.
Write-Host ""
Write-Host "  [3/3] prior density surfaces still in place" -ForegroundColor Cyan
$surfaceChecks = @(
  @{ Name = '.row--compact (PR 4)';          Pattern = '\.row--default\.row--compact' },
  @{ Name = '.chat-list-item--compact (PR 6)'; Pattern = '\.chat-list-item--compact' }
)
foreach ($c in $surfaceChecks) {
  if ($cssContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

if ($fail) {
  Write-Host ""
  Write-Host "PR 7 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 7 wiring checks passed." -ForegroundColor Green
exit 0