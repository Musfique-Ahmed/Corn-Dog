# check-pr8-wiring.ps1
# Verifies that PR 8's Cmd/Ctrl+Shift+D density shortcut + localStorage
# hook landed in the right places. Called by verify-redesign-pr8.bat.
#
# Exits 0 if everything passes, 1 if any check fails.

$ErrorActionPreference = "Stop"
$fail = $false

# --- Check 1: the new hook file exists with the right shape -----------
$hookPath = Join-Path $PSScriptRoot "..\client\src\lib\useSidebarDensity.ts"
Write-Host "  [1/4] client/src/lib/useSidebarDensity.ts exists" -ForegroundColor Cyan
if (Test-Path $hookPath) {
  Write-Host "    OK    file exists" -ForegroundColor Green
  $hookContent = Get-Content $hookPath -Raw
  $hookChecks = @(
    @{ Name = 'SidebarDensity type export';    Pattern = "export\s+type\s+SidebarDensity" },
    @{ Name = 'storage key constant';          Pattern = 'trustcal:sidebar-density' },
    @{ Name = 'storage event listener';        Pattern = "addEventListener\(\s*'storage'" },
    @{ Name = 'CustomEvent broadcast';         Pattern = 'trustcal:density-change' },
    @{ Name = 'toggleDensity returns hook';    Pattern = "return\s*\{\s*density,\s*setDensity,\s*toggleDensity" }
  )
  foreach ($c in $hookChecks) {
    if ($hookContent -match $c.Pattern) {
      Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
    } else {
      Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
      $fail = $true
    }
  }
} else {
  Write-Host "    MISS  file does not exist at $hookPath" -ForegroundColor Red
  $fail = $true
}

# --- Check 2: Sidebar reads from the hook, not prefs ------------------
$sidebarPath = Join-Path $PSScriptRoot "..\client\src\components\sidebar\Sidebar.tsx"
$sidebarContent = Get-Content $sidebarPath -Raw
Write-Host ""
Write-Host "  [2/4] Sidebar imports + uses useSidebarDensity" -ForegroundColor Cyan
$sidebarChecks = @(
  @{ Name = 'imports useSidebarDensity';  Pattern = "import\s+\{[^}]*useSidebarDensity[^}]*\}\s+from\s+['""]@/lib/useSidebarDensity['""]" },
  @{ Name = 'calls useSidebarDensity()';  Pattern = 'useSidebarDensity\(\)' }
)
foreach ($c in $sidebarChecks) {
  if ($sidebarContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 3: AppShell wires the keyboard shortcut ---------------------
$shellPath = Join-Path $PSScriptRoot "..\client\src\components\layout\AppShell.tsx"
$shellContent = Get-Content $shellPath -Raw
Write-Host ""
Write-Host "  [3/4] AppShell wires Cmd/Ctrl+Shift+D" -ForegroundColor Cyan
$shellChecks = @(
  @{ Name = 'imports useToast';              Pattern = "import\s+\{[^}]*useToast[^}]*\}\s+from\s+['""]@/components/common/Toaster['""]" },
  @{ Name = 'imports useSidebarDensity';     Pattern = "import\s+\{[^}]*useSidebarDensity[^}]*\}\s+from\s+['""]@/lib/useSidebarDensity['""]" },
  @{ Name = 'keydown listener registered';   Pattern = "addEventListener\(\s*'keydown'" },
  @{ Name = 'checks meta or ctrl';           Pattern = "e\.metaKey\s*\|\|\s*e\.ctrlKey" },
  @{ Name = 'checks shift';                  Pattern = 'e\.shiftKey' },
  @{ Name = 'skips alt';                     Pattern = 'e\.altKey' },
  @{ Name = 'filters INPUT/TEXTAREA';        Pattern = "tag\s*===\s*'INPUT'\s*\|\|\s*tag\s*===\s*'TEXTAREA'" },
  @{ Name = 'checks key d';                  Pattern = "e\.key\.toLowerCase\(\)\s*!==\s*'d'" },
  @{ Name = 'calls toggleDensity';           Pattern = 'toggleDensity\(\)' },
  @{ Name = 'densityRef mirrors state';      Pattern = 'densityRef\.current\s*=\s*density' }
)
foreach ($c in $shellChecks) {
  if ($shellContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 4: prior density surfaces still in place -------------------
$cssPath = Join-Path $PSScriptRoot "..\client\src\styles\global.css"
$cssContent = Get-Content $cssPath -Raw
Write-Host ""
Write-Host "  [4/4] prior density surfaces still in place" -ForegroundColor Cyan
$surfaceChecks = @(
  @{ Name = '.row--compact (PR 4)';                Pattern = '\.row--default\.row--compact' },
  @{ Name = '.chat-list-item--compact (PR 6)';     Pattern = '\.chat-list-item--compact' },
  @{ Name = '.sidebar-search--compact (PR 7)';     Pattern = '\.sidebar-search--compact' }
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
  Write-Host "PR 8 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 8 wiring checks passed." -ForegroundColor Green
exit 0