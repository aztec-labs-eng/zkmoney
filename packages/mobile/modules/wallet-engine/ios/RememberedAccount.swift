import Foundation

/// The account the phone remembers, so the app can greet it before any passkey: the last that
/// signed in, by its @tag and its passkey's id as base64url. It outlives a sign-out, and the
/// app's `forgetRememberedAccount` deletes it (docs/mobile/README.md, "Signing in").
struct RememberedAccount: Codable, Equatable {
  let tag: String
  let credentialId: String

  private static let key = "money.zk.wallet.remembered-account"

  /// What the phone remembers once the page answered a sign-in by `credentialId` with `reply`,
  /// an `EngineReply`. A sign-in the page refused leaves `remembered`. An account with no tag
  /// leaves none: the phone never greets an account other than the last that signed in.
  static func after(
    reply: String, credentialId: String, remembered: RememberedAccount?
  ) -> RememberedAccount? {
    guard let fields = try? JSONSerialization.jsonObject(with: Data(reply.utf8)) as? [String: Any],
      fields["ok"] as? Bool == true
    else { return remembered }
    let value = fields["value"] as? [String: Any]
    guard let tag = value?["tag"] as? String, !tag.isEmpty else { return nil }
    return RememberedAccount(tag: tag, credentialId: credentialId)
  }

  /// Nil when the phone remembers none, or holds something that is not one.
  static func read(from defaults: UserDefaults = .standard) -> RememberedAccount? {
    guard let text = defaults.string(forKey: key) else { return nil }
    return try? JSONDecoder().decode(Self.self, from: Data(text.utf8))
  }

  /// Remembers `account`, or forgets the one remembered when it is nil.
  static func write(_ account: RememberedAccount?, to defaults: UserDefaults = .standard) {
    guard let json = account?.json else {
      defaults.removeObject(forKey: key)
      return
    }
    defaults.set(json, forKey: key)
  }

  /// As the app reads it: `{ tag, credentialId }` in JSON.
  var json: String? {
    (try? JSONEncoder().encode(self)).map { String(decoding: $0, as: UTF8.self) }
  }
}
