import ExpoModulesCore
import UIKit

// Writes a string to the iOS system pasteboard with cross-device sync
// disabled (`localOnly`) and a short expiration. Bearer values — paylink claim
// URLs (their `#…` fragment is the AES claim key) and one-time receive
// addresses — must not fan out to Apple's Universal Clipboard or linger on the
// pasteboard. `expo-clipboard`'s JS API can't set these `UIPasteboard`
// options, so every clipboard write of a bearer value routes through here.
public class SecureClipboardModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SecureClipboard")

    AsyncFunction("setString") { (value: String, promise: Promise) in
      // UIKit access on main — Expo runs AsyncFunction bodies off the main
      // thread; matches the sibling native modules' convention.
      DispatchQueue.main.async {
        UIPasteboard.general.setItems(
          [["public.utf8-plain-text": value]],
          options: [
            .localOnly: true,
            .expirationDate: Date(timeIntervalSinceNow: 120),
          ]
        )
        promise.resolve(nil)
      }
    }
  }
}
