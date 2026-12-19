import Foundation
import Security

/// The key the wallet page encrypts its two databases with, as a Keychain item of this phone alone.
/// iOS wraps a `WhenUnlockedThisDeviceOnly` item with the phone's own key in every backup, so a
/// backup restored onto another phone, or a phone moved by transfer, carries databases nothing can
/// read. The page then deletes them and syncs again (internal-docs/mobile/README.md, "Where keys rest").
/// Its reads run off the main thread, as Apple asks of Keychain calls.
enum StoreKey {
  private static var item: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "money.zk.wallet.store-key",
      kSecAttrAccount as String: "v1",
      kSecAttrSynchronizable as String: false,
    ]
  }

  /// The key's 32 bytes as hex, made on the first read. While the phone is locked, iOS neither
  /// gives nor saves the item, so a page that boots then waits for the user to unlock it.
  static func read() async throws -> String {
    var raced = false
    while true {
      var found: CFTypeRef?
      let query = item.merging([
        kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
      ]) { $1 }
      var status = SecItemCopyMatching(query as CFDictionary, &found)
      if status == errSecSuccess {
        guard let key = found as? Data, key.count == 32 else { throw failure(errSecDecode) }
        return hex(key)
      }
      if status == errSecItemNotFound {
        let key = try random()
        let attributes = item.merging([
          kSecValueData as String: key,
          kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]) { $1 }
        status = SecItemAdd(attributes as CFDictionary, nil)
        if status == errSecSuccess { return hex(key) }
        // Another read saved its key between the two calls: read that one, once.
        if status == errSecDuplicateItem, !raced {
          raced = true
          continue
        }
      }
      guard status == errSecInteractionNotAllowed else { throw failure(status) }
      // A notice of the unlock can miss a suspended app, so the read asks again each second.
      try await Task.sleep(for: .seconds(1))
    }
  }

  /// Deletes the key, so whatever the databases held under it can never be read again.
  static func forget() throws {
    let status = SecItemDelete(item as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw failure(status) }
  }

  private static func random() throws -> Data {
    var key = Data(count: 32)
    let made = key.withUnsafeMutableBytes {
      SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!)
    }
    guard made == errSecSuccess else { throw failure(made) }
    return key
  }

  private static func hex(_ key: Data) -> String {
    key.map { String(format: "%02x", $0) }.joined()
  }

  private static func failure(_ status: OSStatus) -> NSError {
    NSError(domain: NSOSStatusErrorDomain, code: Int(status))
  }
}
