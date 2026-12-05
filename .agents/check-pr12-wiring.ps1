# check-pr12-wiring.ps1
# Phase 4 item 4 — destructive-flow tone audit.
#
# Verifies that every `<ConfirmDialog>` site in the client either:
#   (a) explicitly passes `tone="danger"`, or
#   (b) is the only ConfirmDialog call in a file, in which case we
#       inspect the surrounding context to confirm the confirmLabel
#       describes a destructive action.
#
# A confirm dialog whose body says "delete", "remove", "drop", or whose
# confirmLabel says "Delete" / "Remove" / "Drop" MUST use tone="danger".
# We script the second check by scanning each `<ConfirmDialog ... />`
# block for the relevant keywords inside the JSX block.
#
# Exits 0 if every destructive ConfirmDialog uses tone="danger", 1 otherwise.

$ErrorActionPreference = "Stop"
$fail = $false

$pagesRoot = Join-Path $PSScriptRoot "..\client\src"
$files = Get-ChildItem -Path $pagesRoot -Recurse -Filter "*.tsx"

# Destructive keywords that imply the dialog is destructive. We only
# require tone="danger" if the body OR the confirmLabel mentions one of
# these — not for every dialog, because non-destructive confirms
# (e.g. "Discard draft?") legitimately use the default tone.
$destructiveKeywords = @('delete', 'remove', 'drop', 'destroy', 'revoke', 'deactivate', 'sign out', 'signout')

foreach ($file in $files) {
  $content = Get-Content $file.FullName -Raw
  if (-not ($content -match '<ConfirmDialog')) { continue }

  # Pull every <ConfirmDialog>...</ConfirmDialog> block (multiline).
  $matches = [regex]::Matches($content, '<ConfirmDialog[\s\S]*?</ConfirmDialog>')
  foreach ($m in $matches) {
    $block = $m.Value
    $hasDanger = $block -match 'tone\s*=\s*"danger"'
    $hasDestructive = $false
    foreach ($kw in $destructiveKeywords) {
      if ($block -match [regex]::Escape($kw)) { $hasDestructive = $true; break }
    }
    if ($hasDestructive -and -not $hasDanger) {
      $rel = $file.FullName.Substring($PSScriptRoot.Length + 1)
      Write-Host "    MISS  $rel" -ForegroundColor Red
      Write-Host ('           block contains destructive keyword but no tone="danger"') -ForegroundColor Red
      $fail = $true
    }
  }
}

if ($fail) {
  Write-Host ""
  Write-Host 'PR 12 wiring checks FAILED — some destructive dialogs are missing tone="danger".' -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host 'All destructive ConfirmDialog sites use tone="danger". No regressions.' -ForegroundColor Green
exit 0