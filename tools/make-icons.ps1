# Draws the placeholder home-screen icon (a route from A to B) in the sizes the app needs.
# Run: powershell -ExecutionPolicy Bypass -File tools\make-icons.ps1
# Replace this when the app gets a real symbol.

Add-Type -AssemblyName System.Drawing

$out = Join-Path (Split-Path $PSScriptRoot -Parent) 'icons'
New-Item -ItemType Directory -Force $out | Out-Null

function New-Icon([int]$size) {
  $bitmap = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bitmap)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::FromArgb(20, 20, 20))

  $light = [System.Drawing.Color]::FromArgb(243, 243, 241)
  $pen = New-Object System.Drawing.Pen $light, ($size * 0.07)
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $brush = New-Object System.Drawing.SolidBrush $light

  # Kept inside the middle 60% so iOS and maskable crops never cut it.
  $ax = $size * 0.30; $ay = $size * 0.68
  $bx = $size * 0.70; $by = $size * 0.32
  $g.DrawBezier($pen, $ax, $ay, ($size * 0.30), ($size * 0.40), ($size * 0.70), ($size * 0.60), $bx, $by)

  $r = $size * 0.085
  $g.FillEllipse($brush, ($ax - $r), ($ay - $r), ($r * 2), ($r * 2))
  $g.FillEllipse($brush, ($bx - $r), ($by - $r), ($r * 2), ($r * 2))

  $file = Join-Path $out "icon-$size.png"
  $bitmap.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bitmap.Dispose()
  Write-Output $file
}

180, 192, 512 | ForEach-Object { New-Icon $_ }
