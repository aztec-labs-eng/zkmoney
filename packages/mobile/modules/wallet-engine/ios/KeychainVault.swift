#if canImport(Security)
import Foundation
import Security

/// The kept account's Keychain item. `WhenPasscodeSetThisDeviceOnly`: iOS refuses the item on a
/// phone with no passcode, deletes it when the passcode is removed, gives it only while the phone
/// is unlocked, and wraps it with the phone's own key in every backup, so it opens on no other
/// phone. Its reads run off the main thread, as Apple asks of Keychain calls.
struct KeychainVault: KeptAccountVault {
  static var item: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "money.zk.wallet.kept-account",
      kSecAttrAccount as String: "v1",
      kSecAttrSynchronizable as String: false,
    ]
  }

  /// What `write` adds for `data`.
  static func attributes(_ data: Data) -> [String: Any] {
    item.merging([
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
    ]) { $1 }
  }

  func read() throws -> KeptAccountFound {
    var found: CFTypeRef?
    let query = Self.item.merging([
      kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
    ]) { $1 }
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    switch status {
    case errSecSuccess:
      guard let data = found as? Data else { throw Self.failure(errSecDecode) }
      return .record(data)
    case errSecItemNotFound: return .none
    case errSecInteractionNotAllowed: return .locked
    default: throw Self.failure(status)
    }
  }

  func write(_ data: Data) throws {
    try delete()
    let status = SecItemAdd(Self.attributes(data) as CFDictionary, nil)
    guard status == errSecSuccess else { throw Self.failure(status) }
  }

  func delete() throws {
    let status = SecItemDelete(Self.item as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw Self.failure(status) }
  }

  private static func failure(_ status: OSStatus) -> NSError {
    NSError(domain: NSOSStatusErrorDomain, code: Int(status))
  }
}

extension KeptAccount {
  static let shared = KeptAccount(vault: KeychainVault(), defaults: .standard)
}
#endif
