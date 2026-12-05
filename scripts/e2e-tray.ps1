param([int] $AppPid)
$ErrorActionPreference = "Stop"
$process = Get-Process -Id $AppPid
if ($process.ProcessName -ne 'cliprecipe' -or @(Get-Process -Name cliprecipe).Count -ne 1) {
    throw 'Native tray test requires a single isolated ClipRecipe process.'
}
$window = $process.MainWindowHandle
if ($window -eq [IntPtr]::Zero) { throw 'No visible test window.' }
Add-Type -AssemblyName UIAutomationClient
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class NativeTrayTest {
    [DllImport("user32")] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wp, IntPtr lp);
    [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32")] public static extern bool ShowWindow(IntPtr hwnd, int action);
}
"@
function Find-TrayElement([string] $pattern) {
    $rootElement = [Windows.Automation.AutomationElement]::RootElement
    foreach ($class in 'Shell_TrayWnd','NotifyIconOverflowWindow','TopLevelWindowForOverflowXamlIsland') {
        $filter = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty, $class)
        $bar = $rootElement.FindFirst([Windows.Automation.TreeScope]::Children, $filter)
        if ($null -eq $bar) { continue }
        $elements = $bar.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
        foreach ($element in $elements) {
            if ($element.Current.Name -match $pattern -and !$element.Current.IsOffscreen) { return $element }
        }
    }
}
function Invoke-TrayElement($element) {
    $action = $null
    if ($element.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$action)) { $action.Invoke(); return }
    if ($element.TryGetCurrentPattern([Windows.Automation.LegacyIAccessiblePattern]::Pattern, [ref]$action)) { $action.DoDefaultAction(); return }
    throw 'The tray item does not expose a default action.'
}
$opened = $false
try {
    [void][NativeTrayTest]::PostMessage($window, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 500
    if ([NativeTrayTest]::IsWindowVisible($window)) { throw 'Closing did not hide the window.' }
    $icon = Find-TrayElement '^剪方 ClipRecipe$'
    if (!$icon) {
        $chevron = Find-TrayElement '显示隐藏的图标|Show hidden icons'
        if (!$chevron) { throw 'Cannot locate notification overflow button.' }
        Invoke-TrayElement $chevron
        $opened = $true
        Start-Sleep -Milliseconds 500
        $icon = Find-TrayElement '^剪方 ClipRecipe$'
    }
    if (!$icon) { throw 'Cannot locate the registered test icon in the shell.' }
    Invoke-TrayElement $icon
    Start-Sleep -Milliseconds 600
    if (![NativeTrayTest]::IsWindowVisible($window)) { throw 'Tray action did not restore the test window.' }
    Write-Output 'WM_CLOSE hid the window. Activating its Explorer tray icon restored the same HWND.'
} finally {
    if (![NativeTrayTest]::IsWindowVisible($window)) { [void][NativeTrayTest]::ShowWindow($window, 5) }
    if ($opened) {
        $closeChevron = Find-TrayElement '隐藏溢出菜单|Hide hidden icons|Hide overflow'
        if ($closeChevron) { Invoke-TrayElement $closeChevron }
    }
}
