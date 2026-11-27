import Foundation

/// What the vault holds of the kept account.
enum KeptAccountFound: Equatable {
  case record(Data)
  case none
  /// The phone is locked, and gives nothing until it is unlocked.
  case locked
}

/// Where the kept account rests: the Keychain on a phone (`KeychainVault`), memory in a test.
protocol KeptAccountVault {
  func read() throws -> KeptAccountFound
  /// Saves `data` in place of anything saved before. Throws on a phone with no passcode.
  func write(_ data: Data) throws
  func delete() throws
}

/// The signed-in account's key, so a launch opens the account without its passkey
/// (docs/mobile/README.md, "Where keys rest"). The page hands the record over after a sign-in and
/// the module hands it back to the page at the next launch, so the app's JavaScript never holds
/// it. The vault keeps it only while the phone has a passcode. The Keychain also keeps an item
/// when the app is deleted, so a flag in `UserDefaults`, which the delete takes with it, says this
/// install kept it; an item without the flag is deleted.
struct KeptAccount {
  let vault: KeptAccountVault
  let defaults: UserDefaults

  private static let flag = "money.zk.wallet.kept-account"

  /// Whether this install keeps an account, which the app asks at launch before any passkey sheet.
  /// An item an earlier install of the app left is deleted here.
  func keeps() -> Bool {
    if defaults.bool(forKey: Self.flag) { return true }
    try? vault.delete()
    return false
  }

  /// The record as the page wrote it, or nil: none kept, or iOS deleted it with the passcode.
  /// While the phone is locked iOS gives nothing, so the read waits for the user to unlock it.
  func read() async throws -> String? {
    guard keeps() else { return nil }
    while true {
      switch try vault.read() {
      case .record(let data):
        guard let record = String(data: data, encoding: .utf8) else {
          try forget()
          return nil
        }
        return record
      case .none:
        defaults.removeObject(forKey: Self.flag)
        return nil
      case .locked:
        // A notice of the unlock can miss a suspended app, so the read asks again each second.
        try await Task.sleep(for: .seconds(1))
      }
    }
  }

  /// Keeps `record` in place of any other. Throws on a phone with no passcode, which keeps none.
  func keep(_ record: String) throws {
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
