# Generates a crisp multi-resolution Windows .ico (16, 32, 48, 64, 128, 256) from icon.png
# using built-in Windows .NET System.Drawing (zero external dependencies).
param(
  [string]$SourcePng = "packages\electron\assets\icon.png",
  [string]$TargetIco = "packages\electron\assets\icon.ico"
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$srcPath = (Resolve-Path $SourcePng).Path
$dstPath = Join-Path (Split-Path $srcPath -Parent) (Split-Path $TargetIco -Leaf)

$srcImg = [System.Drawing.Image]::FromFile($srcPath)
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$pngBuffers = New-Object System.Collections.ArrayList

try {
  $ia = New-Object System.Drawing.Imaging.ImageAttributes
  $ia.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  foreach ($sz in $sizes) {
    $bmp = New-Object System.Drawing.Bitmap($sz, $sz, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    $gfx.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $gfx.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $gfx.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $gfx.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $gfx.Clear([System.Drawing.Color]::Transparent)
    $destRect = New-Object System.Drawing.Rectangle(0, 0, $sz, $sz)
    $gfx.DrawImage($srcImg, $destRect, 0, 0, $srcImg.Width, $srcImg.Height, [System.Drawing.GraphicsUnit]::Pixel, $ia)
    $gfx.Dispose()

    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    [void]$pngBuffers.Add(@{ Size = $sz; Bytes = $ms.ToArray() })
    $ms.Dispose()
  }
  $ia.Dispose()
} finally {
  $srcImg.Dispose()
}

$out = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($out)

# ICONDIR header (6 bytes)
$bw.Write([UInt16]0)
$bw.Write([UInt16]1)
$bw.Write([UInt16]$pngBuffers.Count)

$offset = 6 + (16 * $pngBuffers.Count)
foreach ($entry in $pngBuffers) {
  $dim = if ($entry.Size -ge 256) { [byte]0 } else { [byte]$entry.Size }
  $bw.Write($dim)             # Width
  $bw.Write($dim)             # Height
  $bw.Write([byte]0)          # Color palette
  $bw.Write([byte]0)          # Reserved
  $bw.Write([UInt16]1)        # Color planes
  $bw.Write([UInt16]32)       # Bits per pixel
  $bw.Write([UInt32]$entry.Bytes.Length)
  $bw.Write([UInt32]$offset)
  $offset += $entry.Bytes.Length
}

foreach ($entry in $pngBuffers) {
  $bw.Write($entry.Bytes)
}

$bw.Flush()
[System.IO.File]::WriteAllBytes($dstPath, $out.ToArray())
$bw.Dispose()
$out.Dispose()

Write-Host "Generated multi-resolution ICO: $dstPath ($((Get-Item $dstPath).Length) bytes)"
