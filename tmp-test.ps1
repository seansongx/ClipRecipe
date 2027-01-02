# Windows PowerShell 5.1
param([string]$New, [string]$Old, [string]$Bin, [string]$Id, [string]$From, [string]$To, [string]$Extra)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
$AE = [System.Windows.Automation.AutomationElement]; $TS = [System.Windows.Automation.TreeScope]
$Any = [System.Windows.Automation.Condition]::TrueCondition
$setup = [IO.Path]::GetFileNameWithoutExtension($New)
$key = (Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue | Select-Object -First 0)
$dir = 'C:\my test\app'
$script:bad = 0; $Newer = $To -replace '\d+$', '10'
function Check($name, $ok) { if ($ok) { "PASS $name" } else { "FAIL $name"; $script:bad++; Shot "fail-$($script:bad)" } }
function Shot($n) { try { $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $m = New-Object Drawing.Bitmap $b.Width, $b.Height; $g = [Drawing.Graphics]::FromImage($m); $g.CopyFromScreen(0,0,0,0,$m.Size); New-Item -ItemType Directory -Force shots | Out-Null; $m.Save("$PWD\shots\$n.png") } catch { "shot: $_" } }
function Reg { Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object { $_.MainBinaryName -eq "$Bin.exe" } }
function App { @(Get-Process $Bin -ErrorAction SilentlyContinue) }
function StopApp { App | Stop-Process -Force; Start-Sleep 2 }
function StopSetup { Get-Process $setup -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 1 }
function Windows {
  $ids = @(Get-Process $setup -ErrorAction SilentlyContinue | ForEach-Object Id)
  foreach ($w in $AE::RootElement.FindAll($TS::Children, $Any)) { try { if ($ids -contains $w.Current.ProcessId -and -not $w.Current.IsOffscreen) { $w } } catch {} }
}
function Texts { foreach ($w in Windows) { try { $w.Current.Name; foreach ($e in $w.FindAll($TS::Descendants, $Any)) { $e.Current.Name } } catch {} } }
function WaitText($pattern, $sec = 30) { $end = (Get-Date).AddSeconds($sec); while ((Get-Date) -lt $end) { $t = (Texts) -join "`n"; if ($t -match $pattern) { return $t }; Start-Sleep -Milliseconds 300 }; return $null }
Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);'
function Click($pattern) {
  foreach ($w in Windows) { foreach ($e in $w.FindAll($TS::Descendants, $Any)) { if ($e.Current.ClassName -eq 'Button' -and ($e.Current.Name -replace '&', '') -match $pattern) { [void][W.U]::PostMessage([IntPtr]$e.Current.NativeWindowHandle, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero); return } } }
  foreach ($w in Windows) { foreach ($e in $w.FindAll($TS::Descendants, $Any)) { "el: $($e.Current.ClassName) / $($e.Current.ControlType.ProgrammaticName) / $($e.Current.Name)" | Out-Host } }
  throw "no button $pattern"
}
# waits for every installer process to end, collecting all texts shown on the way
function Finish($sec = 60) {
  $seen = @{}; $end = (Get-Date).AddSeconds($sec); $gone = 0
  while ((Get-Date) -lt $end) {
    if (Get-Process $setup -ErrorAction SilentlyContinue) { $gone = 0; foreach ($x in Texts) { if ($x) { $seen["$x"] = 1 } } } else { $gone++; if ($gone -ge 6) { return ($seen.Keys -join "`n") } }
    Start-Sleep -Milliseconds 150
  }
  Shot 'timeout'; throw "installer still open: $((Texts) -join ' | ')"
}
function WaitApp($sec = 20) { $end = (Get-Date).AddSeconds($sec); while ((Get-Date) -lt $end) { if (App) { return $true }; Start-Sleep -Milliseconds 300 }; return $false }
$wizard = 'Choose Install Location|Destination Folder|Welcome to|uninstall before|Already Installed|欢迎|选择安装位置|卸载'

'--- 1. first install: normal wizard with a directory page'
Start-Process $New
$t = WaitText 'Welcome to|欢迎'; Shot '1-welcome'; Check 'welcome page' ($t)
Click '^Next|下一步'; $t = WaitText 'Destination Folder|选择安装位置'; Shot '1-directory'; Check 'directory page on first install' ($t)
StopSetup; Check 'nothing installed yet' (-not (Reg))

'--- 2. older version installed in a custom directory'
Start-Process $Old -ArgumentList "/S /D=$dir" -Wait
$r = Reg; "installed $($r.DisplayVersion) in $($r.InstallLocation)"; Check 'old installed' ($r.DisplayVersion -eq $From)
Start-Process "$dir\$Bin.exe"; Start-Sleep 8; StopApp
$data = Get-ChildItem $env:APPDATA, $env:LOCALAPPDATA -Directory | Where-Object Name -eq $Id | ForEach-Object FullName
"data dirs: $data"; foreach ($d in $data) { Set-Content "$d\keep.txt" 'x' }
$hash = (Get-FileHash "$dir\$Bin.exe").Hash
Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -Filter *.lnk | Where-Object { $_.Name -notmatch 'Edge' } | Remove-Item
$sw = [Diagnostics.Stopwatch]::StartNew(); Start-Process $New; $t = Finish
"took $([int]$sw.Elapsed.TotalSeconds)s, texts: $($t -replace "`n", ' | ')"
Check 'no wizard pages' ($t -notmatch $wizard)
$r = Reg; Check 'version is new' ($r.DisplayVersion -eq $To); Check 'same directory' ($r.InstallLocation.Trim('"') -eq $dir)
Check 'file replaced' ((Get-FileHash "$dir\$Bin.exe").Hash -ne $hash)
Check 'app opened' (WaitApp); Check 'app runs from the same directory' ((App)[0].Path -eq "$dir\$Bin.exe")
Check 'data kept' ($data -and -not ($data | Where-Object { -not (Test-Path "$_\keep.txt") }))
Check 'no new desktop icon' (-not (Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -Filter *.lnk | Where-Object { $_.Name -notmatch 'Edge' }))

'--- 3. app is running'
Start-Sleep 5; $id = (App)[0].Id
Start-Process $New; $t = WaitText 'is running|正在运行'; Shot '3-running'; "prompt: $($t -replace "`n", ' | ')"; Check 'asks first' ($t); Check 'own reminder' ($t -and (($Extra -and $t -match $Extra) -or (-not $Extra -and $t.Trim() -match '(继续安装。|continue\.)$')))
Click '^Cancel$|^取消'; $null = Finish 20; Check 'cancel leaves the app alone' ((App).Id -contains $id)
Start-Process $New; $null = WaitText 'is running|正在运行'; $sw.Restart(); Click '^OK$|^确定'; $t = Finish
"took $([int]$sw.Elapsed.TotalSeconds)s"; Check 'no wizard pages' ($t -notmatch $wizard)
Check 'app reopened' (WaitApp); Check 'old process closed' (-not ((App).Id -contains $id)); Check 'does not wait 10s' ($sw.Elapsed.TotalSeconds -lt 15)

'--- 4. same version, not running'
StopApp; Start-Process $New; $t = Finish; Check 'no wizard pages' ($t -notmatch $wizard); Check 'app opened' (WaitApp)

'--- 5. newer version installed'
StopApp; Set-ItemProperty (Reg).PSPath DisplayVersion $Newer
Start-Process $New; $t = WaitText 'Welcome to|欢迎'; Check 'normal wizard' ($t)
Click '^Next|下一步'; $t = WaitText 'newer version|更新版本'; Shot '5-newer'; "page: $($t -replace "`n", ' | ')"; Check 'asks about the newer version' ($t)
StopSetup; Check 'nothing changed' ((Reg).DisplayVersion -eq $Newer -and -not (App))

'--- 6. silent and in-app update arguments behave as before'
Set-ItemProperty (Reg).PSPath DisplayVersion $From
$p = Start-Process $New -ArgumentList '/S' -Wait -PassThru; Check 'silent install' ($p.ExitCode -eq 0 -and (Reg).DisplayVersion -eq $To -and -not (App))
Set-ItemProperty (Reg).PSPath DisplayVersion $From
Start-Process $New -ArgumentList '/P /R /UPDATE'; $t = Finish; Check 'in-app update' ($t -notmatch $wizard -and (Reg).DisplayVersion -eq $To -and (WaitApp))
StopApp
"RESULT failures=$($script:bad)"
if ($script:bad) { exit 1 }
