import CryptoKit
import CryptoTokenKit
import ExpoModulesCore
import Foundation
@preconcurrency import LocalAuthentication
import Security

/// The phone key signs no more: the phone's Face ID or Touch ID changed since it was made, or the
/// key is gone. The app's JavaScript reads it by its code.
final class PhoneKeyInvalidatedException: Exception, @unchecked Sendable {
  override var code: String { "WalletEnginePhoneKeyInvalidated" }
  override var reason: String {
    "The phone key no longer signs: this phone's Face ID or Touch ID changed since it was made."
  }
}

/// The slot holds no phone key, or the account the phone remembers lists none. The app's
/// JavaScript reads it by its code.
final class PhoneKeyMissingException: Exception, @unchecked Sendable {
  override var code: String { "WalletEnginePhoneKeyMissing" }
  override var reason: String { "This phone holds no phone key for the account." }
}

/// Face ID or Touch ID can't approve the phone key now: it is off for the app, or locked out until
/// the passcode. No key was used. The app's JavaScript reads it by its code, as on Android.
final class PhoneKeyUnavailableException: Exception, @unchecked Sendable {
  override var code: String { "WalletEnginePhoneKeyCheck" }
  override var reason: String { "Face ID or Touch ID can't approve the phone key now." }
}

/// The account's second key, made on this phone: a P-256 key in the Secure Enclave that signs as a
/// passkey would. Only the faces or fingers set up when it was made approve it
/// (`.biometryCurrentSet`), never the passcode. The account installs it as a backup passkey, with a
/// marked credential id and a random secret that stands in for a passkey's PRF output: the page
/// seals the account's master key under it. The secret is a Keychain item behind the same faces or
/// fingers. A marker item that opens with no check holds the credential id, the public key and the
/// Face ID or Touch ID state of the time, so the app reads the key's state without a sheet. All
/// three are this phone's alone and open on no other phone. Each account has a key of its own, in
/// its slot (`PhoneKeySlot`), and every call names the slot. The words of each sheet come from the
/// app. `make`, `sign` and `open` run off the main thread, as Apple asks of Keychain calls, and
/// so should every other call.
enum PhoneKey {
  /// Whether a slot holds a phone key, and whether it still signs.
  enum State: String {
    case none
    case ready
    /// The key is gone, or the faces or fingers changed since it was made.
    case invalidated
    /// The key stays, but Face ID or Touch ID can't approve it now: it is off for the app, or
    /// locked out until the passcode.
    case unavailable
  }

  /// A key with its secret, as the page installs it or signs in with it: the credential id as
  /// base64url, the public key's x and y and the secret as lowercase hex.
  struct Made {
    let credentialId: String
    let pubkey: String
    let secret: String
  }

  /// What the marker holds.
  private struct Marker: Codable {
    let credentialId: String
    let pubkey: String
    /// The hash of the faces or fingers set up when the key was made.
    let biometry: Data?
  }

  private static let name = "money.zk.wallet.phone-key"

  /// The slot's Secure Enclave key.
  private static func key(_ slot: PhoneKeySlot) -> [String: Any] {
    [
      kSecClass as String: kSecClassKey,
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrApplicationTag as String: Data(slot.keyTag.utf8),
    ]
  }

  /// The secret's item, or the marker's.
  private static func item(_ account: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: name,
      kSecAttrAccount as String: account,
      kSecAttrSynchronizable as String: false,
    ]
  }

  /// Whether this phone can make a phone key: it has a Secure Enclave, and a face or finger set up
  /// that the app may use.
  static func available() -> Bool {
    SecureEnclave.isAvailable
      && LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
  }

  /// The slot's phone key's state, read with no sheet. A change of faces or fingers shows as a new
  /// hash of the set, and the removal of all of them as none set up.
  static func state(_ slot: PhoneKeySlot) -> State {
    guard let marker = marker(slot) else { return .none }
    guard hasKey(slot) else { return .invalidated }
    let context = LAContext()
    var error: NSError?
    if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) {
      return context.domainState.biometry.stateHash == marker.biometry ? .ready : .invalidated
    }
    // Any other refusal, such as a lockout, leaves the set as it was.
    return (error as? LAError)?.code == .biometryNotEnrolled ? .invalidated : .unavailable
  }

  /// The slot's phone key's credential id as base64url and public key as hex, read with no sheet.
  static func credential(_ slot: PhoneKeySlot) -> (credentialId: String, pubkey: String)? {
    marker(slot).map { ($0.credentialId, $0.pubkey) }
  }

  /// Asks once for the person's Face ID or Touch ID, with `reason` on the sheet, then makes a phone
  /// key in `slot`, in place of the slot's earlier key. The empty slot takes no new key. Nil when
  /// the sheet was closed, which leaves the earlier key as it was. A failure leaves no part of the
  /// new key.
  static func make(in slot: PhoneKeySlot, reason: String) async throws -> Made? {
    guard !slot.name.isEmpty else { throw refused("a new phone key goes in an account's slot") }
    let context = LAContext()
    // No passcode button: Face ID or Touch ID alone.
    context.localizedFallbackTitle = ""
    do {
      try await context.evaluatePolicy(
        .deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
    } catch let error where closed(error) {
      return nil
    }
    try forget(slot)
    do {
      return try made(in: slot, after: context)
    } catch {
      try? forget(slot)
      throw error
    }
  }

  /// The answer in place of a signature while Face ID or Touch ID can't approve the key, such as
  /// in a lockout: no signature was made, and the page asks the passkey instead.
  static let unavailableAnswer = "{\"unavailable\":true}"

  /// The slot's phone key's signature over a transaction's `hash`, as a passkey of `rpId` would
  /// give it: the page's `PasskeySignature` in JSON. One Face ID or Touch ID sheet, with `reason`
  /// on it. Nil when the sheet was closed, and `unavailableAnswer` while Face ID or Touch ID can't
  /// approve it. Throws `PhoneKeyInvalidatedException` when the key signs no more.
  static func sign(_ hash: Data, in slot: PhoneKeySlot, rpId: String, reason: String) async throws
    -> String?
  {
    guard hash.count == 32 else { throw refused("a transaction's hash is 32 bytes") }
    switch state(slot) {
    case .none: throw refused("this slot has no phone key")
    case .invalidated: throw PhoneKeyInvalidatedException()
    case .unavailable: return unavailableAnswer
    case .ready: break
    }
    let authenticatorData = PhoneKeyAnswer.authenticatorData(
      rpIdHash: Data(SHA256.hash(data: Data(rpId.utf8))))
    let clientDataJSON = PhoneKeyAnswer.clientDataJSON(challenge: hash, rpId: rpId)
    let context = LAContext()
    context.localizedReason = reason
    // No passcode button: Face ID or Touch ID alone.
    context.localizedFallbackTitle = ""
    let signature: Data
    do {
      signature = try await signing(
        authenticatorData + Data(SHA256.hash(data: clientDataJSON)), in: slot, with: context)
    } catch {
      if closed(error) { return nil }
      switch state(slot) {
      case .invalidated: throw PhoneKeyInvalidatedException()
      case .unavailable: return unavailableAnswer
      default: throw error
      }
    }
    return PhoneKeyAnswer.json(
      authenticatorData: authenticatorData, clientDataJSON: clientDataJSON, signature: signature)
  }

  /// The slot's phone key with its secret, as the page signs in with it, behind one Face ID or
  /// Touch ID sheet with `reason` on it. Nil when the sheet was closed. Throws
  /// `PhoneKeyMissingException` when the slot holds no key, `PhoneKeyInvalidatedException` when it
  /// opens no more, and `PhoneKeyUnavailableException` while Face ID or Touch ID can't approve it.
  static func open(_ slot: PhoneKeySlot, reason: String) async throws -> Made? {
    try checkReady(slot)
    guard let marker = marker(slot) else { throw PhoneKeyMissingException() }
    let context = LAContext()
    // No passcode button: Face ID or Touch ID alone.
    context.localizedFallbackTitle = ""
    do {
      try await context.evaluatePolicy(
        .deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
    } catch {
      if closed(error) { return nil }
      try checkReady(slot)
      // A face or finger that didn't match, or a sheet iOS couldn't show, says nothing of the key.
      if error is LAError { throw PhoneKeyUnavailableException() }
      throw error
    }
    // The check passed on `context`, which opens the secret without asking again.
    context.interactionNotAllowed = true
    var found: CFTypeRef?
    let query = item(slot.secret).merging([
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecUseAuthenticationContext as String: context,
    ]) { $1 }
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    guard status == errSecSuccess, let secret = found as? Data else {
      try checkReady(slot)
      // iOS makes the secret unreadable once the faces or fingers change.
      if status == errSecItemNotFound || status == errSecAuthFailed {
        throw PhoneKeyInvalidatedException()
      }
      throw failure(status == errSecSuccess ? errSecDecode : status)
    }
    guard secret.count == 32 else { throw failure(errSecDecode) }
    return Made(
      credentialId: marker.credentialId, pubkey: marker.pubkey, secret: PhoneKeyAnswer.hex(secret))
  }

  /// Throws unless the slot's key reads ready: its state's exception.
  private static func checkReady(_ slot: PhoneKeySlot) throws {
    switch state(slot) {
    case .none: throw PhoneKeyMissingException()
    case .invalidated: throw PhoneKeyInvalidatedException()
    case .unavailable: throw PhoneKeyUnavailableException()
    case .ready: break
    }
  }

  /// Deletes the slot's key, secret and marker, and no other slot's. The marker goes last, so a key
  /// whose delete failed reads as invalidated, never as ready.
  static func forget(_ slot: PhoneKeySlot) throws {
    for query in [key(slot), item(slot.secret), item(slot.marker)] {
      let status = SecItemDelete(query as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else { throw failure(status) }
    }
  }

  /// The slot's key, secret and marker, made once `context` passed the check, which the secret's
  /// item takes so nothing asks again.
  private static func made(in slot: PhoneKeySlot, after context: LAContext) throws -> Made {
    let keyAccess = try access([.privateKeyUsage, .biometryCurrentSet])
    let attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
      kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String: true,
        kSecAttrApplicationTag as String: Data(slot.keyTag.utf8),
        kSecAttrAccessControl as String: keyAccess,
      ],
    ]
    var error: Unmanaged<CFError>?
    guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
      throw error!.takeRetainedValue() as Error
    }
    guard let publicKey = SecKeyCopyPublicKey(key) else { throw failure(errSecInvalidKeyRef) }
    guard let point = SecKeyCopyExternalRepresentation(publicKey, &error) as Data? else {
      throw error!.takeRetainedValue() as Error
    }
    // 0x04, then x and y.
    guard point.count == 65 else { throw failure(errSecDecode) }
    let credentialId = idMark + (try random(12))
    let secret = try random(32)
    let secretAccess = try access(.biometryCurrentSet)
    try add(
      item(slot.secret).merging([
        kSecValueData as String: secret,
        kSecAttrAccessControl as String: secretAccess,
        kSecUseAuthenticationContext as String: context,
      ]) { $1 })
    let marker = Marker(
      credentialId: PhoneKeyAnswer.base64url(credentialId),
      pubkey: PhoneKeyAnswer.hex(point.dropFirst()),
      biometry: context.domainState.biometry.stateHash)
    let saved = try JSONEncoder().encode(marker)
    try add(
      item(slot.marker).merging([
        kSecValueData as String: saved,
        kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
      ]) { $1 })
    return Made(
      credentialId: marker.credentialId, pubkey: marker.pubkey, secret: PhoneKeyAnswer.hex(secret))
  }

  /// Signs `data` with the slot's Secure Enclave key, which brings up the sheet `context` words.
  /// The call waits for the person, so it holds a thread of its own rather than one of the tasks'
  /// threads.
  private static func signing(_ data: Data, in slot: PhoneKeySlot, with context: LAContext)
    async throws -> Data
  {
    try await withCheckedThrowingContinuation { done in
      DispatchQueue.global(qos: .userInitiated).async {
        done.resume(with: Result { try Self.signature(over: data, in: slot, with: context) })
      }
    }
  }

  private static func signature(over data: Data, in slot: PhoneKeySlot, with context: LAContext)
    throws -> Data
  {
    var found: CFTypeRef?
    let query = key(slot).merging([
      kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
      kSecReturnRef as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecUseAuthenticationContext as String: context,
    ]) { $1 }
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    guard status == errSecSuccess, let found else { throw failure(status) }
    var error: Unmanaged<CFError>?
    guard
      let signature = SecKeyCreateSignature(
        found as! SecKey, .ecdsaSignatureMessageX962SHA256, data as CFData, &error) as Data?
    else { throw error!.takeRetainedValue() as Error }
    return signature
  }

  /// The slot's marker, read with no sheet. Nil when there is none, or while the phone is locked.
  private static func marker(_ slot: PhoneKeySlot) -> Marker? {
    var found: CFTypeRef?
    let query = item(slot.marker).merging([
      kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
    ]) { $1 }
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess,
      let data = found as? Data
    else { return nil }
    return try? JSONDecoder().decode(Marker.self, from: data)
  }

  /// Whether the slot's Secure Enclave key is there, asked with no sheet.
  private static func hasKey(_ slot: PhoneKeySlot) -> Bool {
    let quiet = LAContext()
    quiet.interactionNotAllowed = true
    let query = key(slot).merging([
      kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecUseAuthenticationContext as String: quiet,
    ]) { $1 }
    let status = SecItemCopyMatching(query as CFDictionary, nil)
    return status == errSecSuccess || status == errSecInteractionNotAllowed
  }

  /// Usable while the phone has a passcode, on this phone alone, and only after `flags`' check.
  private static func access(_ flags: SecAccessControlCreateFlags) throws -> SecAccessControl {
    var error: Unmanaged<CFError>?
    guard
      let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, flags, &error)
    else { throw error!.takeRetainedValue() as Error }
    return access
  }

  private static func add(_ attributes: [String: Any]) throws {
    let status = SecItemAdd(attributes as CFDictionary, nil)
    guard status == errSecSuccess else { throw failure(status) }
  }

  /// The first bytes of every phone key's credential id, `zkpk`: another phone's page tells a phone
  /// key from a backup passkey on the account by them.
  private static let idMark = Data("zkpk".utf8)

  private static func random(_ count: Int) throws -> Data {
    var bytes = Data(count: count)
    let made = bytes.withUnsafeMutableBytes {
      SecRandomCopyBytes(kSecRandomDefault, count, $0.baseAddress!)
    }
    guard made == errSecSuccess else { throw failure(made) }
    return bytes
  }

  /// Whether `error`, or one under it, says the person, the app or iOS closed the sheet. A Secure
  /// Enclave signature may report it as CryptoTokenKit's error over LocalAuthentication's.
  private static func closed(_ error: Error) -> Bool {
    if let error = error as? LAError {
      return [.userCancel, .appCancel, .systemCancel].contains(error.code)
    }
    let error = error as NSError
    if error.domain == NSOSStatusErrorDomain && error.code == Int(errSecUserCanceled) { return true }
    if error.domain == TKErrorDomain && error.code == TKError.Code.canceledByUser.rawValue {
      return true
    }
    return (error.userInfo[NSUnderlyingErrorKey] as? Error).map(closed) ?? false
  }

  private static func refused(_ description: String) -> Exception {
    Exception(name: "WalletEngineRefused", description: description)
  }

  private static func failure(_ status: OSStatus) -> NSError {
    NSError(domain: NSOSStatusErrorDomain, code: Int(status))
  }
}
