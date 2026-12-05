// 用法：swift scripts/e2e-macos-tray.swift <已开启托盘的 ClipRecipe 测试实例 PID>
import AppKit
import ApplicationServices

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func element(_ parent: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = attribute(parent, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

func waitFor(_ description: String, _ condition: () -> Bool) {
    for _ in 0..<50 {
        if condition() { return }
        Thread.sleep(forTimeInterval: 0.1)
    }
    fail(description)
}

guard CommandLine.arguments.count == 2, let pid = Int32(CommandLine.arguments[1]),
      NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.xiaofany.cliprecipe"
else { fail("请提供 ClipRecipe 测试实例的 PID。") }
guard AXIsProcessTrusted() else { fail("运行此测试需要 macOS 辅助功能权限。") }

func visibleWindowID() -> Int? {
    let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
    let main = windows.first {
        ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowName as String] as? String) == "剪方 ClipRecipe"
    }
    return main?[kCGWindowNumber as String] as? Int
}

let app = AXUIElementCreateApplication(pid)
guard let original = visibleWindowID(), let window = element(app, "AXMainWindow"),
      let close = element(window, "AXCloseButton"), let extras = element(app, "AXExtrasMenuBar"),
      let icons = attribute(extras, "AXChildren") as? [AXUIElement],
      let icon = icons.first(where: { (attribute($0, "AXHelp") as? String) == "剪方 ClipRecipe" })
else { fail("请显示测试实例的主窗口并开启关闭到托盘。") }
guard (attribute(icon, "AXDescription") as? String) == "剪方，显示主窗口" else { fail("菜单栏按钮缺少操作说明。") }

guard AXUIElementPerformAction(close, kAXPressAction as CFString) == .success else { fail("无法关闭测试窗口。") }
waitFor("关闭后主窗口仍然可见。") { visibleWindowID() == nil }
guard AXUIElementPerformAction(icon, kAXPressAction as CFString) == .success else { fail("菜单栏按钮拒绝 AXPress。") }
waitFor("执行 AXPress 后未恢复原窗口。") { visibleWindowID() == original }
print("通过：菜单栏辅助功能动作恢复了同一主窗口。")
