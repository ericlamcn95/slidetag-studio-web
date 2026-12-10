param([Parameter(Mandatory)][string]$Source, [Parameter(Mandatory)][string]$Output)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$directory = (New-Item -ItemType Directory -Force -Path $Output).FullName
foreach ($file in Get-ChildItem -LiteralPath $Source -File) {
  if ($file.Extension -notin '.png','.jpg','.jpeg') { continue }
  $sourceImage = [Drawing.Image]::FromFile($file.FullName)
  try {
    $side = [Math]::Min($sourceImage.Width,$sourceImage.Height)
    $bitmap = [Drawing.Bitmap]::new(240,240)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
      $graphics.Clear([Drawing.Color]::White)
      $graphics.InterpolationMode = 'HighQualityBicubic'
      $graphics.DrawImage($sourceImage,[Drawing.RectangleF]::new(0,0,240,240),
        [Drawing.RectangleF]::new(($sourceImage.Width-$side)/2,($sourceImage.Height-$side)/2,$side,$side),[Drawing.GraphicsUnit]::Pixel)
      $data = $bitmap.LockBits([Drawing.Rectangle]::new(0,0,240,240),
        [Drawing.Imaging.ImageLockMode]::ReadOnly,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
      try {
        $bytes = [byte[]]::new(240*240*4)
        for ($y=0; $y -lt 240; $y++) {
          [Runtime.InteropServices.Marshal]::Copy([IntPtr]::Add($data.Scan0,$y*$data.Stride),$bytes,$y*960,960)
        }
        [IO.File]::WriteAllBytes((Join-Path $directory "$($file.BaseName).bgra"),$bytes)
      } finally { $bitmap.UnlockBits($data) }
    } finally { $graphics.Dispose(); $bitmap.Dispose() }
  } finally { $sourceImage.Dispose() }
}
