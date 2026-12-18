import Foundation

/// The passkeys this phone has seen on a security key, by id: one this phone created there, or
/// one that answered a sign-in from there. iOS finds no such passkey on the phone, so a payment, and a
/// sign-in that names the passkey, ask the key for it (internal-docs/mobile/README.md, "Signing
/// in").
enum SecurityKeyPasskeys {
  private static let key = "money.zk.wallet.security-key-passkeys"

  static func holds(_ credential: Data, in defaults: UserDefaults = .standard) -> Bool {
    ids(in: defaults).contains(credential)
  }

  static func remember(_ credential: Data, in defaults: UserDefaults = .standard) {
    let known = ids(in: defaults)
    if known.contains(credential) { return }
    defaults.set(known + [credential], forKey: key)
  }

  private static func ids(in defaults: UserDefaults) -> [Data] {
    defaults.array(forKey: key) as? [Data] ?? []
  }
}
