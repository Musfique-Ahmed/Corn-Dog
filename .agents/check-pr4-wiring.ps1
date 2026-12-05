# check-pr4-wiring.ps1
# Verifies that PR 4's RouteTransition primitive and NavRow density work
# landed in the right places. Called by verify-redesign-pr4.bat.
#
# Exits 0 if everything passes, 1 if any check fails.

$ErrorActionPreference = "Stop"
$fail = $false

# --- Check 1: App.tsx imports + uses RouteTransition -----------------------
$appPath = Join-Path $PSScriptRoot "..\client\src\App.tsx"
$appContent = Get-Content $appPath -Raw
Write-Host "  [1/4] App.tsx imports + uses RouteTransition" -ForegroundColor Cyan
$appChecks = @(
  @{ Name = "import RouteTransition"; Pattern = "import\s*\{[^}]*RouteTransition[^}]*\}\s*from\s*['""]\@?/components/ui['""]" },
  @{ Name = "wraps renderRoute()";    Pattern = "<RouteTransition\s+routeKey=\{route\.name\}>" }
)
foreach ($c in $appChecks) {
  if ($appContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 2: NavRow has the density prop ----------------------------------
$navRowPath = Join-Path $PSScriptRoot "..\client\src\components\ui\NavRow.tsx"
$navRowContent = Get-Content $navRowPath -Raw
Write-Host ""
Write-Host "  [2/4] NavRow has density prop" -ForegroundColor Cyan
$navRowChecks = @(
  @{ Name = "NavRowDensity type";        Pattern = "export type NavRowDensity" },
  @{ Name = "density?: NavRowDensity";   Pattern = "density\?:\s*NavRowDensity" },
  @{ Name = "default 'comfortable'";     Pattern = "density\s*=\s*'comfortable'" },
  @{ Name = "data-density attribute";    Pattern = "data-density=\{density\}" },
  @{ Name = "row--compact class";        Pattern = "row--compact" }
)
foreach ($c in $navRowChecks) {
  if ($navRowContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 3: global.css has the route-enter keyframe + compact rules ----
$cssPath = Join-Path $PSScriptRoot "..\client\src\styles\global.css"
$cssContent = Get-Content $cssPath -Raw
Write-Host ""
Write-Host "  [3/4] global.css has route-enter keyframe + .row--compact rules" -ForegroundColor Cyan
$cssChecks = @(
  @{ Name = "route-transition wrapper";     Pattern = "\.route-transition\s*\{" },
  @{ Name = "display: contents on wrapper";  Pattern = "display:\s*contents" },
  @{ Name = "@keyframes route-enter";        Pattern = "@keyframes\s+route-enter" },
  @{ Name = ".row--default.row--compact";     Pattern = "\.row--default\.row--compact" },
  @{ Name = ".row--footer.row--compact";     Pattern = "\.row--footer\.row--compact" },
  @{ Name = "uses --dur-base token";         Pattern = "var\(--dur-base\)\s+var\(--ease-emphasized\)" }
)
foreach ($c in $cssChecks) {
  if ($cssContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 4: barrel exports ----------------------------------------------
$barrelPath = Join-Path $PSScriptRoot "..\client\src\components\ui\index.ts"
$barrelContent = Get-Content $barrelPath -Raw
Write-Host ""
Write-Host "  [4/4] ui/index.ts re-exports RouteTransition + NavRowDensity" -ForegroundColor Cyan
$barrelChecks = @(
  @{ Name = "RouteTransition export";   Pattern = "export\s*\{\s*RouteTransition\s*\}" },
  @{ Name = "RouteTransitionProps";     Pattern = "RouteTransitionProps" },
  @{ Name = "NavRowDensity type export"; Pattern = "NavRowDensity" }
)
foreach ($c in $barrelChecks) {
  if ($barrelContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

if ($fail) {
  Write-Host ""
  Write-Host "PR 4 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 4 wiring checks passed." -ForegroundColor Green
exit 0