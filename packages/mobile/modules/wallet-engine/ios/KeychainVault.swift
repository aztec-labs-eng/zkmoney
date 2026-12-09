#if canImport(Security) && canImport(LocalAuthentication)
import Foundation
import LocalAuthentication
import Security

/// The kept account's Keychain item, which only a face or finger set up when it was kept opens
/// (`.biometryCurrentSet`): iOS makes it unreadable when a face or finger is added or removed, and
/// deletes it with the passcode. `WhenPasscodeSetThisDeviceOnly` refuses it on a phone with no
/// passcode and wraps it with the phone's own key in every backup, so it opens on no other phone.
/// Its reads run off the main thread, as Apple asks of Keychain calls.
struct KeychainVault: KeptAccountVault {
  static var item: [String: Any] {
    service.merging([kSecAttrAccount as String: "v2"]) { $1 }
  }

  /// Every account of the service: `v2`, and the `v1` that opened without Face ID.
  private static var service: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "money.zk.wallet.kept-account",
      kSecAttrSynchronizable as String: false,
    ]
  }

  /// The words of the Face ID or Touch ID sheet.
  static let reason = "Open your wallet"
  static let fallback = "Use passkey"

  /// What `write` adds for `data`.
  static func attributes(_ data: Data) throws -> [String: Any] {
    var error: Unmanaged<CFError>?
    guard
      let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, &error)
    else { throw error!.takeRetainedValue() as Error }
    return item.merging([
      kSecValueData as String: data,
      kSecAttrAccessControl as String: access,
    ]) { $1 }
  }

  func ready() -> Bool {
    LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
  }

  func read() async throws -> KeptAccountFound {
    // Whether there is an item to open, before any sheet: one that needs Face ID answers
    // `errSecInteractionNotAllowed` to a context that may not ask.
    let quiet = LAContext()
    quiet.interactionNotAllowed = true
    switch copy(Self.item.merging([kSecReturnAttributes as String: true]) { $1 }, quiet).status {
    case errSecSuccess, errSecInteractionNotAllowed: break
    case errSecItemNotFound: return .none
    case let status: throw Self.failure(status)
    }
    let context = LAContext()
    context.localizedFallbackTitle = Self.fallback
    do {
      try await context.evaluatePolicy(
        .deviceOwnerAuthenticationWithBiometrics, localizedReason: Self.reason)
    } catch let error as LAError {
      switch error.code {
      case .userFallback: return .fallback
      case .biometryNotAvailable, .biometryNotEnrolled, .biometryLockout, .passcodeNotSet:
        return .unavailable
      default: return .cancelled
      }
    }
    // The check passed on `context`, which opens the item without asking again.
    context.interactionNotAllowed = true
    let read = copy(Self.item.merging([kSecReturnData as String: true]) { $1 }, context)
    guard read.status == errSecSuccess else { return .invalidated }
    guard let data = read.found as? Data else { throw Self.failure(errSecDecode) }
    return .record(data)
  }

  func write(_ data: Data) throws {
    let attributes = try Self.attributes(data)
    try delete()
    let status = SecItemAdd(attributes as CFDictionary, nil)
    guard status == errSecSuccess else { throw Self.failure(status) }
  }

  func delete() throws {
    let status = SecItemDelete(Self.service as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw Self.failure(status) }
  }

  private func copy(_ query: [String: Any], _ context: LAContext) -> (
    status: OSStatus, found: CFTypeRef?
  ) {
    var found: CFTypeRef?
    let query = query.merging([
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecUseAuthenticationContext as String: context,
    ]) { $1 }
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    return (status, found)
  }

  private static func failure(_ status: OSStatus) -> NSError {
    NSError(domain: NSOSStatusErrorDomain, code: Int(status))
  }
}

extension KeptAccount {
  static let shared = KeptAccount(vault: KeychainVault(), defaults: .standard)
}

/// How this phone checks its owner, for the app's words: nil on a phone with neither Face ID nor
/// Touch ID. `ready` when one is set up and the app may use it.
enum UnlockMethod {
  static func current() -> [String: Any]? {
    let context = LAContext()
    let ready = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
    // Set by the call above, whatever it answered.
    switch context.biometryType {
    case .faceID: return ["kind": "faceID", "ready": ready]
    case .touchID: return ["kind": "touchID", "ready": ready]
    default: return nil
    }
  }
}
#endif
