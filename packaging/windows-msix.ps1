# Packs Fuselane as an MSIX for the Microsoft Store (packaging/msix): the built program, the
# licence and notice files, the icons and the manifest. Nothing else: the Store copy has no
# videos from pages, so it needs none of the helper programs (yt-dlp, deno, ffmpeg) the
# installer's copy fetches, and a Store app may not download programs to run anyway. The
# Store signs what it's given with Microsoft's certificate, so Smart App Control and
# SmartScreen let it run from the first install and Windows shows our own publisher name, at
# no cost (docs/adr/0015-microsoft-store-build.md).
#
#   packaging/windows-msix.ps1 -Exe target/x86_64-pc-windows-msvc/release/fuselane-desktop.exe [-Out msix] [-Test]
#
# The package is left unsigned in -Out: that's the file to upload in Partner Center.
# -Test also signs a copy with a throwaway certificate, installs it on this machine, starts it
# the way the Start menu does, checks it runs from its package and says in its log that the
# updater, page videos, start at login and the browser extension are off, and removes it. It
# installs into Windows, so run -Test on CI or a spare PC, not your own. The Store copy keeps
# its data in a folder of its own ("Fuselane Store"), never the installer's "Fuselane", so a
# Fuselane already on the PC is not touched; -Test checks the package never created that one.
#
# The identity comes from Partner Center (the reserved app's Product identity page) through
# MSIX_IDENTITY_NAME, MSIX_PUBLISHER and MSIX_PUBLISHER_DISPLAY_NAME. Without them a test
# identity is used: fine for -Test, refused by the Store.
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [string]$Out = 'msix',
  [switch]$Test
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot

function Fail($msg) {
  Write-Host "::error::$msg"
  exit 1
}
function Tool($name) {
  # The newest Windows SDK's x64 tools (GitHub's Windows runners have the SDK).
  $found = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\$name" -ErrorAction SilentlyContinue |
    Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
  if (-not $found) { Fail "$name not found: install the Windows SDK" }
  return $found.FullName
}

$Exe = (Resolve-Path $Exe).Path
$main = Split-Path -Leaf $Exe

# The version: Cargo.toml's [workspace.package] one. MSIX wants four numbers and the Store
# wants the last one 0, so 1.2.0 and 1.2.0-beta.1 both become 1.2.0.0. Only stable versions
# go to the Store (a later 1.2.0 couldn't replace a beta packed as 1.2.0.0).
$cargo = Get-Content -Raw (Join-Path $repo 'Cargo.toml')
$ws = [regex]::Match($cargo, '(?ms)^\[workspace\.package\](.*?)(^\[|\z)').Groups[1].Value
$semver = [regex]::Match($ws, '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
$v = [regex]::Match($semver, '^(\d+)\.(\d+)\.(\d+)')
if (-not $v.Success) { Fail "can't read the version from Cargo.toml" }
$msixVersion = "$($v.Groups[1].Value).$($v.Groups[2].Value).$($v.Groups[3].Value).0"
$prerelease = $semver.Contains('-')

$identity = if ($env:MSIX_IDENTITY_NAME) { $env:MSIX_IDENTITY_NAME } else { 'ClearCraftLabs.Fuselane.Test' }
$publisher = if ($env:MSIX_PUBLISHER) { $env:MSIX_PUBLISHER } else { 'CN=FuselaneTest' }
$publisherName = if ($env:MSIX_PUBLISHER_DISPLAY_NAME) { $env:MSIX_PUBLISHER_DISPLAY_NAME } else { 'ClearCraft Labs' }
$forStore = [bool]($env:MSIX_IDENTITY_NAME -and $env:MSIX_PUBLISHER)
Write-Host "Packing Fuselane $semver as $msixVersion ($identity, $publisher, shown as '$publisherName')"
if (-not $forStore) { Write-Host '::notice::No Partner Center identity set: this package is for testing, the Store would refuse it.' }
if ($prerelease) { Write-Host "::notice::$semver is a prerelease: test it, but upload only stable versions to the Store." }

$work = Join-Path ($(if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() })) 'fuselane-msix'
$pkg = Join-Path $work 'package'
Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $pkg, (Join-Path $pkg 'Assets') | Out-Null

# 1. The program, and the licence and notice that go with every copy of it.
Copy-Item $Exe (Join-Path $pkg $main)
foreach ($f in @('LICENSE', 'NOTICE')) {
  $src = Join-Path $repo $f
  if (-not (Test-Path $src)) { Fail "$f is missing from the repository" }
  Copy-Item $src (Join-Path $pkg $f)
}

# 2. Icons and the manifest.
$assets = Get-ChildItem (Join-Path $PSScriptRoot 'msix/Assets/*.png')
if (-not $assets) { Fail 'packaging/msix/Assets has no icons: run node packaging/msix/render-assets.mjs' }
Copy-Item $assets.FullName (Join-Path $pkg 'Assets')
$xml = Get-Content -Raw (Join-Path $PSScriptRoot 'msix/AppxManifest.xml')
$esc = { param($s) [Security.SecurityElement]::Escape($s) }
$xml = $xml.Replace('{{IDENTITY_NAME}}', (& $esc $identity))
$xml = $xml.Replace('{{PUBLISHER_DISPLAY_NAME}}', (& $esc $publisherName))
$xml = $xml.Replace('{{PUBLISHER}}', (& $esc $publisher))
$xml = $xml.Replace('{{VERSION}}', $msixVersion)
$xml = $xml.Replace('{{EXE}}', (& $esc $main))
if ($xml -match '\{\{[A-Z_]+\}\}') { Fail "the manifest still has $($Matches[0])" }
try { [void][xml]$xml } catch { Fail "the manifest isn't well-formed XML: $($_.Exception.Message)" }
[IO.File]::WriteAllText((Join-Path $pkg 'AppxManifest.xml'), $xml, (New-Object Text.UTF8Encoding($false)))

# 3. resources.pri, so Windows picks the icon size for each place (taskbar, Start, Settings).
$makepri = Tool 'makepri.exe'
$priconfig = Join-Path $work 'priconfig.xml'
& $makepri createconfig /cf $priconfig /dq en-US /o | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'makepri createconfig failed' }
& $makepri new /pr $pkg /cf $priconfig /mn (Join-Path $pkg 'AppxManifest.xml') /of (Join-Path $pkg 'resources.pri') /o | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'makepri new failed' }

# 4. The package (makeappx checks the manifest against the schema as it packs).
New-Item -ItemType Directory -Force $Out | Out-Null
$msix = Join-Path (Resolve-Path $Out).Path "Fuselane_${semver}_x64.msix"
$makeappx = Tool 'makeappx.exe'
& $makeappx pack /d $pkg /p $msix /o
if ($LASTEXITCODE -ne 0) { Fail 'makeappx pack failed' }
Write-Host ("Package: {0} ({1:N1} MB)" -f $msix, ((Get-Item $msix).Length / 1MB))
if (-not $Test) { exit 0 }

# ---- -Test: install a signed copy, start it, check it, remove it. ----
$signtool = Tool 'signtool.exe'
$signed = Join-Path $work 'Fuselane-test.msix'
Copy-Item $msix $signed
$cert = New-SelfSignedCertificate -Type Custom -Subject $publisher -KeyUsage DigitalSignature `
  -FriendlyName 'Fuselane MSIX test' -CertStoreLocation 'Cert:\CurrentUser\My' `
  -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
$pfx = Join-Path $work 'test.pfx'
$cer = Join-Path $work 'test.cer'
$pass = ConvertTo-SecureString -String ([guid]::NewGuid().ToString()) -Force -AsPlainText
Export-PfxCertificate -Cert $cert -FilePath $pfx -Password $pass | Out-Null
Export-Certificate -Cert $cert -FilePath $cer | Out-Null
$plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($pass))
& $signtool sign /fd SHA256 /f $pfx /p $plain $signed
if ($LASTEXITCODE -ne 0) { Fail 'signing the test copy failed' }
Import-Certificate -FilePath $cer -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople' | Out-Null

$installed = $null
$procName = [IO.Path]::GetFileNameWithoutExtension($main)
try {
  Add-AppxPackage -Path $signed
  $installed = Get-AppxPackage -Name $identity
  if (-not $installed) { Fail 'the package installed, but Windows doesn''t list it' }
  Write-Host "Installed: $($installed.PackageFullName) in $($installed.InstallLocation)"
  foreach ($f in @($main, 'LICENSE', 'NOTICE', 'resources.pri')) {
    if (-not (Test-Path (Join-Path $installed.InstallLocation $f))) { Fail "the installed package has no $f" }
  }
  # Nothing that fetches or runs a helper program may ship in it.
  $helpers = Get-ChildItem $installed.InstallLocation -Recurse -Include 'yt-dlp*', 'deno*', 'ffmpeg*' -ErrorAction SilentlyContinue
  if ($helpers) { Fail "the package has helper programs it must not ship: $($helpers.Name -join ', ')" }

  # The links and files it registers (the manifest as Windows read it).
  $installedManifest = (Get-AppxPackageManifest -Package $installed.PackageFullName).OuterXml
  foreach ($want in @('Name="fuselane"', 'Name="magnet"', '.torrent', 'windows.firewallRules')) {
    if (-not $installedManifest.Contains($want)) { Fail "the installed manifest has no $want" }
  }

  # Whether the installer's web view folder was already on this PC before the start.
  $installerProfileBefore = Test-Path (Join-Path $env:LOCALAPPDATA 'app.fuselane')

  # Started as the Start menu does, so it runs with the package's identity.
  Start-Process explorer.exe -ArgumentList "shell:AppsFolder\$($installed.PackageFamilyName)!Fuselane"
  $proc = $null
  $until = (Get-Date).AddSeconds(60)
  while (-not $proc -and (Get-Date) -lt $until) {
    Start-Sleep -Seconds 1
    $proc = Get-Process -Name $procName -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -and $_.Path.StartsWith($installed.InstallLocation, [StringComparison]::OrdinalIgnoreCase) } |
      Select-Object -First 1
  }
  if (-not $proc) { Fail 'Fuselane didn''t start from its package within 60 s' }
  Write-Host "Running from the package: $($proc.Path) (pid $($proc.Id))"

  # Its log (AppData writes from a package land in the package's own folder) must say it
  # knows it's the Store copy, and what that turns off: this is how the updater is checked.
  $private = Join-Path $env:LOCALAPPDATA "Packages\$($installed.PackageFamilyName)\LocalCache"
  $logs = @(Join-Path $private 'Roaming\Fuselane Store\logs\fuselane.log')
  $line = $null
  $log = $null
  $until = (Get-Date).AddSeconds(45)
  while (-not $line -and (Get-Date) -lt $until) {
    Start-Sleep -Seconds 1
    foreach ($l in $logs) {
      if (Test-Path $l) {
        $hit = Select-String -Path $l -SimpleMatch 'running from the Microsoft Store package' | Select-Object -Last 1
        if ($hit) { $line = $hit.Line; $log = $l }
      }
    }
  }
  if (-not $line) {
    foreach ($l in $logs) { if (Test-Path $l) { Write-Host "--- $l"; Get-Content $l | Select-Object -Last 40 } }
    Fail 'the app didn''t log that it runs from the Store package'
  }
  Write-Host "Log says: $line"
  foreach ($off in @('self-update: off', 'page videos: off', 'start at login: off', 'browser extension: off')) {
    if (-not $line.Contains($off)) { Fail "the Store copy's log doesn't say '$off'" }
  }
  Start-Sleep -Seconds 10
  if ($proc.HasExited) {
    Get-Content $log | Select-Object -Last 60
    Fail "Fuselane stopped by itself (exit code $($proc.ExitCode))"
  }
  Write-Host "Log: $log"
  Get-Content $log | Select-Object -Last 15

  # Its data is in its own folder: the installer's "Fuselane" folder was never created or
  # opened by the package (a private copy of it would show up here if it had been).
  foreach ($other in @((Join-Path $private 'Roaming\Fuselane'), (Join-Path $private 'Local\Fuselane'))) {
    if (Test-Path $other) { Fail "the Store copy used the installer's data folder name: $other" }
  }
  # Its web view profile is its own too: Tauri puts it in %LOCALAPPDATA%\<identifier>, and the
  # Store copy's identifier is app.fuselane.store (the installer's is app.fuselane). Windows may
  # keep that folder in the package's private area or in the real %LOCALAPPDATA%: look in both,
  # for up to 30 s, and say which. Fail if it is in neither, or if the installer's folder
  # appeared (when it did not exist before the start; otherwise it proves nothing).
  $realLocal = $env:LOCALAPPDATA
  $profileFolders = @(
    (Join-Path $private 'Local\app.fuselane.store'),
    (Join-Path $realLocal 'app.fuselane.store')
  )
  $found = $null
  $until = (Get-Date).AddSeconds(30)
  while (-not $found -and (Get-Date) -lt $until) {
    $found = $profileFolders | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $found) { Start-Sleep -Seconds 1 }
  }
  if (-not $found) { Fail "no web view profile folder app.fuselane.store in the package's private area or in $realLocal" }
  Write-Host "Web view profile: $found"
  if ($found -eq $profileFolders[1]) {
    Write-Host '::notice::The web view profile is in the real LOCALAPPDATA: uninstalling may leave it behind.'
  }
  $installerReal = Join-Path $realLocal 'app.fuselane'
  if (Test-Path (Join-Path $private 'Local\app.fuselane')) {
    Fail "the Store copy used the installer's identifier folder in its private area: $(Join-Path $private 'Local\app.fuselane')"
  }
  if ((Test-Path $installerReal) -and -not $installerProfileBefore) {
    Fail "the Store copy created the installer's identifier folder: $installerReal"
  }
  if ((Test-Path $installerReal) -and $installerProfileBefore) {
    Write-Host '::notice::An installer copy''s app.fuselane folder was already there before the start, so its absence is not checked.'
  }

  # The firewall rule for Nearby, if Windows exposes it (informational: how Windows lists
  # package rules differs between builds, so a miss here is a note, not a failure).
  try {
    $rules = Get-NetFirewallApplicationFilter -PolicyStore ActiveStore -ErrorAction Stop |
      Where-Object { $_.Program -like "*$($installed.PackageFamilyName)*" -or $_.Program -like "*$($installed.PackageFullName)*" }
    if ($rules) { Write-Host "Firewall rules found for the package: $(@($rules).Count)" }
    else { Write-Host '::notice::No firewall rule listed for the package (Windows may list package rules elsewhere); check by hand.' }
  } catch { Write-Host "::notice::Couldn't read the firewall rules ($($_.Exception.Message))." }
  Write-Host 'Store package test: OK'
} finally {
  Get-Process -Name $procName -ErrorAction SilentlyContinue |
    Where-Object { $installed -and $_.Path -and $_.Path.StartsWith($installed.InstallLocation, [StringComparison]::OrdinalIgnoreCase) } |
    Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  if ($installed) { Remove-AppxPackage -Package $installed.PackageFullName -ErrorAction SilentlyContinue }
  Get-ChildItem 'Cert:\LocalMachine\TrustedPeople', 'Cert:\CurrentUser\My' |
    Where-Object { $_.Thumbprint -eq $cert.Thumbprint } | Remove-Item -ErrorAction SilentlyContinue
}
