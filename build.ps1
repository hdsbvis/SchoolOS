# Builds dist\SchoolOS-Setup.exe (the installer with everything inside).
# Needs: Windows 10/11, Node.js (node + npm) installed. The C# compiler ships with Windows (.NET Framework 4.x).
#   powershell -ExecutionPolicy Bypass -File build.ps1
param([string]$Node = "")
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$dist  = Join-Path $PSScriptRoot 'dist'
$stage = Join-Path $dist 'stage'
$csc   = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { throw "C# compiler not found at $csc" }
if (-not $Node) { $Node = (Get-Command node -ErrorAction Stop).Source }

Write-Host "Cleaning dist..."
if (Test-Path $dist) { Remove-Item -Recurse -Force $dist }
New-Item -ItemType Directory -Force $stage, "$stage\app", "$stage\tools", "$stage\runtime" | Out-Null

Write-Host "Copying app files..."
Copy-Item server.cjs, sync.cjs, extras.cjs, reports.cjs, pdftext.cjs, edge-auth.cjs, package.json, LICENSE, README.md $stage
if (Test-Path package-lock.json) { Copy-Item package-lock.json $stage }
Copy-Item app\index.html, app\extras.js, app\extras.css "$stage\app\"
Copy-Item launcher\SchoolOS.ico "$stage\tools\"   # icon for Windows notifications

Write-Host "Installing dependencies..."
Push-Location $stage
& npm install --omit=dev --no-audit --no-fund --loglevel=error
if ($LASTEXITCODE) { throw "npm install failed" }
Pop-Location

Write-Host "Bundling Node.js runtime from $Node ..."
Copy-Item $Node "$stage\runtime\node.exe"

Write-Host "Compiling SchoolOS.exe and the app scanner..."
& $csc /nologo /target:winexe /win32icon:launcher\SchoolOS.ico /r:System.Windows.Forms.dll /r:System.Drawing.dll "/out:$stage\SchoolOS.exe" launcher\SchoolOS.cs
if ($LASTEXITCODE) { throw "launcher build failed" }
& $csc /nologo /target:exe /r:System.Drawing.dll "/out:$stage\tools\appscan.exe" launcher\appscan.cs
if ($LASTEXITCODE) { throw "appscan build failed" }

Write-Host "Packing payload..."
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, "$dist\payload.zip", [System.IO.Compression.CompressionLevel]::Optimal, $false)

Write-Host "Compiling the installer..."
& $csc /nologo /target:winexe /win32icon:launcher\SchoolOS.ico /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:System.Management.dll "/resource:$dist\payload.zip,payload.zip" "/out:$dist\SchoolOS-Setup.exe" installer\Setup.cs
if ($LASTEXITCODE) { throw "installer build failed" }

Remove-Item -Recurse -Force $stage, "$dist\payload.zip"
$size = [math]::Round((Get-Item "$dist\SchoolOS-Setup.exe").Length / 1MB, 1)
Write-Host "Built dist\SchoolOS-Setup.exe ($size MB)"
