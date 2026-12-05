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
Copy-Item server.cjs, sync.cjs, extras.cjs, cloud.cjs, reports.cjs, pdftext.cjs, edge-auth.cjs, absences.cjs, package.json, LICENSE, README.md $stage
if (Test-Path package-lock.json) { Copy-Item package-lock.json $stage }
Copy-Item app\index.html, app\extras.js, app\extras.css, app\mini.html, app\sw.js, app\manifest.webmanifest, app\*.png "$stage\app\"
Copy-Item launcher\SchoolOS.ico "$stage\tools\"   # icon for Windows notifications

Write-Host "Installing dependencies..."
Push-Location $stage
& npm install --omit=dev --no-audit --no-fund --loglevel=error
if ($LASTEXITCODE) { throw "npm install failed" }
Pop-Location

Write-Host "Bundling Node.js runtime from $Node ..."
Copy-Item $Node "$stage\runtime\node.exe"

Write-Host "Getting the WebView2 SDK (the app window)..."
$wvVer = '1.0.4370.26'
$wvHash = '1C0DACAC84B70109B3FD42F90C53A0BA942ABC3A87590D7A4E0CCD86E4A06CF4'
$lib = Join-Path $PSScriptRoot "launcher\lib\webview2-$wvVer"
if (-not (Test-Path "$lib\WebView2Loader.dll")) {
  New-Item -ItemType Directory -Force $lib | Out-Null
  $pkg = Join-Path $lib 'webview2.nupkg'
  Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$wvVer/microsoft.web.webview2.$wvVer.nupkg" -OutFile $pkg -UseBasicParsing
  if ((Get-FileHash $pkg -Algorithm SHA256).Hash -ne $wvHash) { Remove-Item $pkg; throw "WebView2 SDK download did not match the expected hash" }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($pkg)
  foreach ($e in $zip.Entries) {
    if ($e.FullName -in 'lib/net462/Microsoft.Web.WebView2.Core.dll', 'lib/net462/Microsoft.Web.WebView2.WinForms.dll', 'runtimes/win-x64/native/WebView2Loader.dll') {
      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, (Join-Path $lib $e.Name), $true)
    }
  }
  $zip.Dispose(); Remove-Item $pkg
}
Copy-Item "$lib\Microsoft.Web.WebView2.Core.dll", "$lib\Microsoft.Web.WebView2.WinForms.dll", "$lib\WebView2Loader.dll" $stage
# the C# compiler cannot read very long paths, so it references copies in a short folder
$ref = Join-Path $env:TEMP "schoolos-wv2-$wvVer"
New-Item -ItemType Directory -Force $ref | Out-Null
Copy-Item "$lib\Microsoft.Web.WebView2.Core.dll", "$lib\Microsoft.Web.WebView2.WinForms.dll" $ref

Write-Host "Compiling SchoolOS.exe and the app scanner..."
& $csc /nologo /target:winexe /platform:x64 /win32icon:launcher\SchoolOS.ico /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Management.dll "/r:$ref\Microsoft.Web.WebView2.Core.dll" "/r:$ref\Microsoft.Web.WebView2.WinForms.dll" "/out:$stage\SchoolOS.exe" launcher\SchoolOS.cs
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
