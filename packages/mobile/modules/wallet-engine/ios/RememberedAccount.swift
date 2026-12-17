import Foundation

/// An account the phone remembers, so the way in can offer it before any passkey: by its @tag and
/// its passkey's id as base64url. `registering` while its @tag waits for the first deposit that
/// registers it: until then only this phone's data opens it, so the way in offers it alone
/// (internal-docs/mobile/README.md, "Signing in"). `phoneKeySlot` names the slot of the phone key
/// the account lists, as the page last named it, so the way in can open the account with that key.
struct RememberedAccount: Codable, Equatable {
  let tag: String
  let credentialId: String
  var registering: Bool?
  var phoneKeySlot: String?

  init(tag: String, credentialId: String, registering: Bool? = nil, phoneKeySlot: String? = nil) {
    self.tag = tag
    self.credentialId = credentialId
    self.registering = registering == true ? true : nil
    self.phoneKeySlot = phoneKeySlot
  }

  private static let key = "money.zk.wallet.remembered-accounts"
  /// Where a build before the list kept its one account, which the list starts from.
  private static let legacyKey = "money.zk.wallet.remembered-account"

  /// The accounts the phone remembers once the page answered a sign-in or a sign-up by
  /// `credentialId` with `reply`, an `EngineReply`: the account it opened first, as the last
  /// used. A sign-up's account registers its @tag later, and its phone key's slot is the one the
  /// reply names. A sign-in the page refused leaves `remembered`. An account with no tag leaves
  /// none: the phone never offers an account first that isn't the last that signed in.
  static func after(
    reply: String, credentialId: String, signingUp: Bool = false, remembered: [RememberedAccount]
  ) -> [RememberedAccount] {
    guard let fields = try? JSONSerialization.jsonObject(with: Data(reply.utf8)) as? [String: Any],
      fields["ok"] as? Bool == true
    else { return remembered }
    let value = fields["value"] as? [String: Any]
    guard let tag = value?["tag"] as? String, !tag.isEmpty else { return [] }
    let before = remembered.first { $0.tag == tag }
    let opened = RememberedAccount(
      tag: tag, credentialId: credentialId, registering: signingUp || before?.registering == true,
      phoneKeySlot: value?["phoneKeySlot"] as? String)
    return [opened] + remembered.filter { $0.tag != tag && $0.credentialId != credentialId }
  }

  /// `remembered` without the account whose passkey is `credentialId`.
  static func removing(_ credentialId: String, from remembered: [RememberedAccount])
    -> [RememberedAccount]
  {
    remembered.filter { $0.credentialId != credentialId }
  }

  /// `remembered` once `tag` has registered, so the way in lists it.
  static func registered(_ tag: String, in remembered: [RememberedAccount]) -> [RememberedAccount] {
    remembered.map {
      guard $0.tag == tag else { return $0 }
      var registered = $0
      registered.registering = nil
      return registered
    }
  }

  /// The passkey ids of the accounts in `remembered` that their phone key opens now, as `ready`
  /// reads each slot's key, in the order they are remembered. An account whose @tag still registers
  /// is left out, as is one with no phone key.
  static func phoneKeySignIns(_ remembered: [RememberedAccount], ready: (PhoneKeySlot) -> Bool)
    -> [String]
  {
    remembered.compactMap { account in
      guard account.registering != true, let slot = account.phoneKeySlot.flatMap(PhoneKeySlot.init),
        ready(slot)
      else { return nil }
      return account.credentialId
    }
  }

  /// The account whose passkey is `credentialId`, with the slot of its phone key, or nil when the
  /// phone remembers none that lists a phone key.
  static func withPhoneKey(_ credentialId: String, in remembered: [RememberedAccount]) -> (
    account: RememberedAccount, slot: PhoneKeySlot
  )? {
    guard let account = remembered.first(where: { $0.credentialId == credentialId }),
      let slot = account.phoneKeySlot.flatMap(PhoneKeySlot.init)
    else { return nil }
    return (account, slot)
  }

  /// Newest first. Before the list's first write, the one account a build before it kept. That may
  /// be a new account whose @tag still registers, so the way in offers it alone until it opens.
  static func read(from defaults: UserDefaults = .standard) -> [RememberedAccount] {
    if let text = defaults.string(forKey: key) {
      return (try? JSONDecoder().decode([RememberedAccount].self, from: Data(text.utf8))) ?? []
    }
    guard let text = defaults.string(forKey: legacyKey),
      let one = try? JSONDecoder().decode(RememberedAccount.self, from: Data(text.utf8))
    else { return [] }
    return [RememberedAccount(tag: one.tag, credentialId: one.credentialId, registering: true)]
  }

  /// Remembers `accounts` in place of the list, and of the one account a build before it kept.
  static func write(_ accounts: [RememberedAccount], to defaults: UserDefaults = .standard) {
    defaults.removeObject(forKey: legacyKey)
    guard !accounts.isEmpty, let json = json(accounts) else {
      defaults.removeObject(forKey: key)
      return
    }
    defaults.set(json, forKey: key)
  }

  /// As the app reads them: `[{ tag, credentialId, registering?, phoneKeySlot? }]` in JSON, newest
  /// first.
  static func json(_ accounts: [RememberedAccount]) -> String? {
    (try? JSONEncoder().encode(accounts)).map { String(decoding: $0, as: UTF8.self) }
  }
}
