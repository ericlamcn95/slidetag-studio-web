param([Parameter(Mandatory)][string]$Output)
$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Force -Path $Output).FullName
$fixtures = Get-Content -Raw (Join-Path $PSScriptRoot 'fixtures.json') | ConvertFrom-Json
foreach ($fixture in $fixtures) {
  $file = Join-Path $directory $fixture.file
  if ((Test-Path -LiteralPath $file) -and (Get-FileHash -LiteralPath $file).Hash -eq $fixture.sha256) { continue }
  $staging = "$file.download"
  curl.exe --fail --silent --show-error --location --user-agent 'SlideTagStudioBenchmark/1.0' --output $staging $fixture.url
  if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $staging).Hash -ne $fixture.sha256) {
    throw "Could not reproduce fixture $($fixture.file)"
  }
  Move-Item -Force -LiteralPath $staging -Destination $file
}
