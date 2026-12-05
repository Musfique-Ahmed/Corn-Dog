# check-pr3-css.ps1
# Verifies that PR 3's motion / focus / responsive-width work landed in
# client/src/styles/global.css. Called by verify-redesign-pr3.bat.
#
# Exits 0 if everything passes, 1 if any check fails.

$ErrorActionPreference = "Stop"
$path = Join-Path $PSScriptRoot "..\client\src\styles\global.css"
$content = Get-Content $path -Raw
$fail = $false

# --- Check 1: focus-visible block exists -------------------------------------
$focusVisibleTokens = @(
  ":focus-visible",
  ":focus { outline: none;",
  "outline: 2px solid var(--accent);"
)
Write-Host "  [1/3] :focus-visible block present" -ForegroundColor Cyan
foreach ($t in $focusVisibleTokens) {
  $count = ($content -split [regex]::Escape($t)).Length - 1
  if ($count -gt 0) {
    Write-Host ("    OK    ""{0}"" (×{1})" -f $t, $count) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  ""{0}"" not found" -f $t) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 2: --intelligence-width is the responsive clamp -------------------
Write-Host ""
Write-Host "  [2/3] --intelligence-width uses clamp()" -ForegroundColor Cyan
$intelWidthMatch = [regex]::Match($content, '--intelligence-width:\s*([^;]+);')
if ($intelWidthMatch.Success) {
  $value = $intelWidthMatch.Groups[1].Value.Trim()
  if ($value -like "clamp(*") {
    Write-Host ("    OK    --intelligence-width: {0}" -f $value) -ForegroundColor Green
  } else {
    Write-Host ("    FAIL  --intelligence-width: {0} (expected clamp(...))" -f $value) -ForegroundColor Red
    $fail = $true
  }
} else {
  Write-Host "    FAIL  --intelligence-width declaration not found" -ForegroundColor Red
  $fail = $true
}

# --- Check 3: no raw transition / animation literals left -------------------
Write-Host ""
Write-Host "  [3/3] No raw transition / animation literals remaining" -ForegroundColor Cyan
# Patterns we forbid. Each is a regex that matches a transition or animation
# line using a raw .Xs / ms value + ease / cubic-bezier.
$forbidden = @(
  'transition\s*:[^;]*\b\d+ms\b\s+(ease|cubic-bezier)',                 # 120ms ease
  'transition\s*:[^;]*\.\d+s\s+(ease|cubic-bezier)',                   # .12s ease
  'transition\s*:[^;]*cubic-bezier\(',                                   # raw cubic-bezier
  'animation\s*:[^;]*\b\d+ms\b\s+(ease|cubic-bezier)',                  # animation: foo 120ms ease
  'animation\s*:[^;]*\.\d+s\s+(ease|cubic-bezier)'                      # animation: foo .12s ease
)
$literalFail = $false
foreach ($pat in $forbidden) {
  $hits = [regex]::Matches($content, $pat)
  if ($hits.Count -gt 0) {
    foreach ($h in $hits) {
      # Truncate match for display.
      $text = $h.Value
      if ($text.Length -gt 80) { $text = $text.Substring(0, 80) + "..." }
      Write-Host ("    LITERAL  {0}" -f $text) -ForegroundColor Red
      $literalFail = $true
    }
  }
}
if (-not $literalFail) {
  Write-Host "    OK    no raw transition / animation literals found" -ForegroundColor Green
} else {
  $fail = $true
}

if ($fail) {
  Write-Host ""
  Write-Host "PR 3 CSS checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 3 CSS checks passed." -ForegroundColor Green
exit 0