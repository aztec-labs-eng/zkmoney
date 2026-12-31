#if canImport(CryptoKit) && canImport(Security)
import CryptoKit
import Foundation
import Security

/// Seals the transfer-check bundle, which holds the account's address secret, with AES-256-GCM
/// under a Keychain key of its own. The background task runs while the phone is locked, when the
/// store key (StoreKey.swift) does not open, so this key opens from the first unlock after a
/// restart. It never leaves this phone. The same on Android (`TransferCheckStore`).
enum TransferCheckSeal {
  private static var item: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "money.zk.wallet.transfer-check-key",
      kSecAttrAccount as String: "v1",
      kSecAttrSynchronizable as String: false,
    ]
  }

  /// What the first `seal` adds for `key`.
  static func attributes(_ key: SymmetricKey) -> [String: Any] {
    item.merging([
      kSecValueData as String: key.withUnsafeBytes { Data($0) },
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]) { $1 }
  }

  /// Seals `bundle`, and makes the key when the phone has none.
  static func seal(_ bundle: String) throws -> Data {
    try seal(bundle, with: find() ?? make())
  }

  /// Opens what `seal` gave. It throws once the key is forgotten.
  static func open(_ sealed: Data) throws -> String {
    guard let key = try find() else { throw failure(errSecItemNotFound) }
    return try open(sealed, with: key)
  }

  /// Deletes the key, so no copy of the bundle can be read again.
  static func forget() throws {
    let status = SecItemDelete(item as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw failure(status) }
  }

  static func seal(_ bundle: String, with key: SymmetricKey) throws -> Data {
    // `combined` is nil only for a nonce of another size than the default.
    try AES.GCM.seal(Data(bundle.utf8), using: key).combined!
  }

  static func open(_ sealed: Data, with key: SymmetricKey) throws -> String {
    String(decoding: try AES.GCM.open(.init(combined: sealed), using: key), as: UTF8.self)
  }

  private static func find() throws -> SymmetricKey? {
    var found: CFTypeRef?
    let query = item.merging([
      kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
    ]) { $1 }
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let key = found as? Data else { throw failure(status) }
    return SymmetricKey(data: key)
  }

  private static func make() throws -> SymmetricKey {
    let key = SymmetricKey(size: .bits256)
    let status = SecItemAdd(attributes(key) as CFDictionary, nil)
    guard status == errSecSuccess else { throw failure(status) }
    return key
  }

  private static func failure(_ status: OSStatus) -> NSError {
    NSError(domain: NSOSStatusErrorDomain, code: Int(status))
  }
}
#endif
