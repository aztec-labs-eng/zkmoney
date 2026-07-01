import ExpoModulesCore
import UIKit

// Pasteboard write with cross-device sync off (`localOnly`) and a short expiry,
// so bearer values (paylink URLs, receive addresses) don't reach Universal
// Clipboard or linger. expo-clipboard's JS API can't set these options.
public class SecureClipboardModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SecureClipboard")

    AsyncFunction("setString") { (value: String, promise: Promise) in
      // UIKit on main — Expo runs AsyncFunction bodies off the main thread.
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
