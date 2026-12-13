param(
  [string]$OutputPath = (Join-Path $PSScriptRoot '..\assets\LiveCardDot.exe')
)

# Build the taskbar-dot helper with the .NET Framework compiler that ships with
# Windows 10/11 (no SDK, no NuGet, no signing).
$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
  $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path $csc)) {
  throw 'csc.exe not found (.NET Framework 4.x is required)'
}

$source = Join-Path $PSScriptRoot '..\assets\LiveCardDot.cs'
& $csc /nologo /target:exe /optimize+ /out:$OutputPath /r:System.Drawing.dll $source
if ($LASTEXITCODE -ne 0) {
  throw "csc failed with exit code $LASTEXITCODE"
}
Get-Item $OutputPath | Select-Object FullName, Length, LastWriteTime
