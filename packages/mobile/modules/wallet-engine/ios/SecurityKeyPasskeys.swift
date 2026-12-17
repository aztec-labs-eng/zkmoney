import Foundation

/// The passkeys this phone has seen on a security key, by id: one this phone created there, or
/// one that answered a sign-in from there. iOS finds no such passkey on the phone, so a payment, and a
/// sign-in that names the passkey, ask the key for it (internal-docs/mobile/README.md, "Signing
/// in").
enum SecurityKeyPasskeys {
  private static let key = "money.zk.wallet.security-key-passkeys"

  static func holds(_ credential: Data, in defaults: UserDefaults = .standard) -> Bool {
    all(in: defaults).contains(credential)
  }

  static func remember(_ credential: Data, in defaults: UserDefaults = .standard) {
    let known = all(in: defaults)
    if known.contains(credential) { return }
    defaults.set(known + [credential], forKey: key)
  }

  /// Every passkey the phone has seen on a key, so the log-in sheet can mark them.
  static func all(in defaults: UserDefaults = .standard) -> [Data] {
    defaults.array(forKey: key) as? [Data] ?? []
  }
}
