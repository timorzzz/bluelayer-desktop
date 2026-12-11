import Foundation
import CoreGraphics
let pid = Int(CommandLine.arguments[1])!
for _ in 0..<30 {
    let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String:Any]] ?? []
    if windows.contains(where: { ($0[kCGWindowOwnerPID as String] as? Int) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }) {
        print("Installed application opened a visible window")
        exit(0)
    }
    Thread.sleep(forTimeInterval: 1)
}
print("Installed application did not show a window in the runner desktop session")
exit(1)
