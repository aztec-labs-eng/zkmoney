import Foundation

/// What the vault gives of the kept account, once it asked for the person's Face ID or Touch ID.
enum KeptAccountFound: Equatable {
  case record(Data)
  case none
  /// The person closed the check, or it didn't match them.
  case cancelled
  /// The person chose their passkey instead.
  case fallback
  /// The record opens no more: the phone's faces or fingers changed since it was kept.
  case invalidated
  /// The phone can't check a face or a finger now: none is set up, the app may not use Face ID, or
  /// too many tries failed.
  case unavailable
}

/// Where the kept account rests: the Keychain on a phone (`KeychainVault`), memory in a test.
protocol KeptAccountVault {
  /// Whether the phone can check a face or a finger now.
  func ready() -> Bool
  /// The record, behind the person's Face ID or Touch ID.
  func read() async throws -> KeptAccountFound
  /// Saves `data` in place of anything saved before, for the faces or fingers set up now alone.
  func write(_ data: Data) throws
  func delete() throws
}

/// What opening the kept account gives the app.
enum KeptAccountOpening: Equatable {
  case record(String)
  /// None is kept: the app asks for the passkey.
  case none
  /// The person closed Face ID: the app offers it again beside the passkey.
  case cancelled
  /// The person chose their passkey: the app asks for it.
  case fallback
  /// The record no longer opens and is gone: the person signs in once with their passkey.
  case invalidated
}

/// The signed-in account's key, so a launch opens the account with Face ID or Touch ID instead of
/// its passkey (internal-docs/mobile/README.md, "Where keys rest"). The page hands the record over after a
/// sign-in and the module hands it back to the page at the next launch, so the app's JavaScript
/// never holds it. The Keychain also keeps an item when the app is deleted, so a flag in
/// `UserDefaults`, which the delete takes with it, says this install kept it; an item without the
/// flag is deleted.
struct KeptAccount {
  let vault: KeptAccountVault
  let defaults: UserDefaults

  private static let flag = "money.zk.wallet.kept-account"

  /// Whether this install keeps an account the phone can open now, which the app asks at launch
  /// before any passkey sheet. An item an earlier install left, or one no face or finger can open
  /// any more, is deleted here.
  func keeps() -> Bool {
    if defaults.bool(forKey: Self.flag), vault.ready() { return true }
    try? forget()
    return false
  }

  /// Asks for the person's Face ID or Touch ID and gives the record as the page wrote it. A record
  /// that opens no more is deleted, so the person's passkey keeps it again at their next sign-in.
  func open() async throws -> KeptAccountOpening {
    guard keeps() else { return .none }
    switch try await vault.read() {
    case .record(let data):
      guard let record = String(data: data, encoding: .utf8) else {
        try forget()
        return .invalidated
      }
      return .record(record)
    case .none:
      // The flag outlived the item: iOS took it with the faces or fingers it was kept for.
      try forget()
      return .invalidated
    case .cancelled: return .cancelled
    case .fallback: return .fallback
    case .invalidated:
      try forget()
      return .invalidated
    case .unavailable:
      try forget()
      return .none
    }
  }

  /// Keeps `record` in place of any other. Throws on a phone with no face or finger set up, which
  /// keeps none.
  func keep(_ record: String) throws {
    guard vault.ready() else {
      try? forget()
      throw NSError(
        domain: "KeptAccount", code: 1,
        userInfo: [NSLocalizedDescriptionKey: "the phone has no Face ID or Touch ID set up"])
    }
    try vault.write(Data(record.utf8))
    defaults.set(true, forKey: Self.flag)
  }

  /// Deletes the record. The flag goes first, so a record whose delete failed is never read.
  func forget() throws {
    defaults.removeObject(forKey: Self.flag)
    try vault.delete()
  }

  /// The passkey the record names, base64url: it signs the account's payments.
  static func credential(in record: String) -> String? {
    let fields = try? JSONSerialization.jsonObject(with: Data(record.utf8)) as? [String: Any]
    guard let id = fields?["credentialId"] as? String, !id.isEmpty else { return nil }
    return id
  }
}
