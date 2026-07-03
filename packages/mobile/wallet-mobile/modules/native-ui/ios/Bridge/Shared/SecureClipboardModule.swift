import ExpoModulesCore
import UIKit

// Pasteboard write for bearer values (paylink URLs, receive addresses). The
// caller sets both `localOnly` (cross-device Universal Clipboard sync) and the
// expiry — expo-clipboard's JS API can't set either — so callers that want the
// value to sync across the user's devices can opt in; the TS wrapper defaults
// them to local-only and a short expiry.
public class SecureClipboardModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SecureClipboard")

    AsyncFunction("setString") { (value: String, localOnly: Bool, expirySeconds: Double, promise: Promise) in
      // UIKit on main — Expo runs AsyncFunction bodies off the main thread.
      DispatchQueue.main.async {
        UIPasteboard.general.setItems(
          [["public.utf8-plain-text": value]],
          options: [
            .localOnly: localOnly,
            .expirationDate: Date(timeIntervalSinceNow: expirySeconds),
          ]
        )
        promise.resolve(nil)
      }
    }
  }
}
