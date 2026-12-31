import AuthenticationServices
import CryptoKit
import ExpoModulesCore
import LocalAuthentication
import UIKit

/// The phone has no passcode, which iOS needs to create or use a passkey, so no passkey sheet came
/// up. The app's JavaScript reads it by its code, and a sign-up answers the page with
/// `PasskeyCreator.noScreenLock`.
final class NoScreenLockException: Exception, @unchecked Sendable {
  override var code: String { "WalletEngineNoScreenLock" }
  override var reason: String { "This phone has no passcode, which a passkey needs." }
}

/// iOS failed the request twice before any passkey sheet came up: it has not verified that the
/// passkey domain names this app (`PasskeyRetry`). The app's JavaScript reads it by its code, and
/// a sign-up's or a backup passkey's request fails with it in place of the page's reply.
final class PasskeyUnverifiedException: Exception, @unchecked Sendable {
  override var code: String { "WalletEnginePasskeyUnverified" }
  override var reason: String {
    "iOS has not verified that this app may use the passkey domain's passkeys."
  }
}

/// The page reads an error's `localizedDescription`: the reason, then iOS's own words.
extension PasskeyUnverifiedException: LocalizedError {
  var errorDescription: String? { description }
}

/// Where a backup passkey goes, and the sign-up passkey it must not be.
struct PasskeyBackup {
  let exclude: Data
  let onSecurityKey: Bool
}

/// Asks iOS for a passkey of the build's domain, or for a new one, and gives the passkey's answer
/// as the page reads it, in JSON.
@MainActor
final class PasskeyPrompt: NSObject, ASAuthorizationControllerDelegate,
  ASAuthorizationControllerPresentationContextProviding
{
  private let window: UIWindow
  /// Nothing else keeps the controller alive until it calls back.
  private var controller: ASAuthorizationController?
  private var answered: CheckedContinuation<ASAuthorizationCredential?, Error>?
  private typealias Passkey = ASAuthorizationPlatformPublicKeyCredentialAssertion
  private typealias NewPasskey = ASAuthorizationPlatformPublicKeyCredentialRegistration
  private typealias KeyPasskey = ASAuthorizationSecurityKeyPublicKeyCredentialAssertion
  private typealias NewKeyPasskey = ASAuthorizationSecurityKeyPublicKeyCredentialRegistration
  private typealias KeyDescriptor = ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor
  /// A passkey's answer as the page reads it, its id, and whether a security key gave it.
  typealias Asked = (answer: String, credential: Data, onSecurityKey: Bool)

  init(window: UIWindow) {
    self.window = window
  }

  /// A sign-in: the passkey's answer as the page's `PasskeyAssertion`, or nil when the user
  /// dismissed the sheet. With `credential`, iOS offers that passkey alone, from a security key
  /// when `onSecurityKey`, else from the phone, and from iOS 26.5 on also from a key when
  /// `unseen`, a passkey this phone has never logged in with; without, every passkey of the domain,
  /// another device's included, and from iOS 26.5 on, a security key's. Throws
  /// `NoScreenLockException` on a phone with no passcode.
  func ask(
    _ request: PasskeyRequest, allowing credential: Data?, onSecurityKey: Bool, unseen: Bool
  ) async throws -> Asked? {
    #if DEBUG && targetEnvironment(simulator)
    if try await SoftwarePasskey.answers(request) {
      return try await SoftwarePasskey.ask(request, allowing: credential, in: window)
    }
    #endif
    try Self.requirePasscode()
    let answered = try await performNeedingPasscode {
      if let credential {
        let only = Self.only(
          credential, onSecurityKey: onSecurityKey, for: request, over: Self.challenge(), prf: true)
        guard unseen, !onSecurityKey, #available(iOS 26.5, *) else { return [only] }
        let key = Self.keyAssertion(for: request, over: Self.challenge(), allowing: credential)
        key.prf = .inputValues(Self.salts(of: request))
        return [only, key]
      }
      let assertion = Self.assertion(for: request, over: Self.challenge())
      assertion.prf = .inputValues(Self.salts(of: request))
      guard #available(iOS 26.5, *) else { return [assertion] }
      let key = Self.keyAssertion(for: request, over: Self.challenge(), allowing: nil)
      key.prf = .inputValues(Self.salts(of: request))
      return [assertion, key]
    }
    return try Self.asserted(answered)
  }

  /// A new passkey for `userName`, as the page's `PasskeyRegistration`, or nil when the user
  /// dismissed the sheet. The page wrote `userHandle`; iOS stores it with the passkey and hands it
  /// back at each sign-in. From iOS 26.5 on, the sheet also offers a security key
  /// (`keyRegistration`). A `backup` passkey goes on a security key or in a manager other than the
  /// sign-up passkey's. Throws `NoScreenLockException` on a phone with no passcode.
  func create(
    userName: String, userHandle: Data, for request: PasskeyRequest, backup: PasskeyBackup? = nil
  ) async throws -> Asked? {
    #if DEBUG && targetEnvironment(simulator)
    if backup == nil, try await SoftwarePasskey.answers(request) {
      return try await SoftwarePasskey.create(
        userName: userName, userHandle: userHandle, for: request, in: window)
    }
    #endif
    try Self.requirePasscode()
    let made = try await performNeedingPasscode {
      if let backup, backup.onSecurityKey {
        return [
          Self.keyRegistration(
            userName: userName, userHandle: userHandle, for: request, excluding: backup.exclude)
        ]
      }
      let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(
        relyingPartyIdentifier: request.rpId)
      // Random, as for a sign-in: the page never picks what a passkey signs.
      let registration = provider.createCredentialRegistrationRequest(
        challenge: Self.challenge(), name: userName, userID: userHandle)
      registration.displayName = userName
      // A PRF read without user verification is another secret.
      registration.userVerificationPreference = .required
      registration.prf = .inputValues(Self.salts(of: request))
      if let backup {
        // The manager that holds the sign-up passkey refuses, so the person picks another one.
        registration.excludedCredentials = [
          ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: backup.exclude)
        ]
        return [registration]
      }
      guard #available(iOS 26.5, *) else { return [registration] }
      let key = Self.keyRegistration(
        userName: userName, userHandle: userHandle, for: request, excluding: nil)
      return [registration, key]
    }
    guard let made else { return nil }
    switch made {
    case let passkey as NewPasskey:
      let answer = try Self.json(
        created: passkey, Self.attachment(passkey.attachment), passkey.prf)
      return (answer, passkey.credentialID, false)
    case let passkey as NewKeyPasskey:
      var prf: ASAuthorizationPublicKeyCredentialPRFRegistrationOutput?
      if #available(iOS 26.5, *) { prf = passkey.prf }
      let transports = passkey.transports.map(\.rawValue)
      let answer = try Self.json(created: passkey, "cross-platform", prf, transports: transports)
      return (answer, passkey.credentialID, true)
    default:
      throw Self.notAPasskey
    }
  }

  /// The PRF of `credential`, a passkey just created whose creation gave none, on this phone or on
  /// a security key, as the page's `PasskeyAssertion`, or nil when the user dismissed the sheet.
  /// Only `PasskeyCreator` may ask.
  func read(
    _ credential: Data, onSecurityKey: Bool, for request: PasskeyRequest
  ) async throws -> String? {
    let answered = try await perform {
      [
        Self.only(
          credential, onSecurityKey: onSecurityKey, for: request, over: Self.challenge(), prf: true)
      ]
    }
    return try Self.asserted(answered)?.answer
  }

  /// `credential`'s signature over a transaction's hash, from a security key when `onSecurityKey`,
  /// as the page's `PasskeySignature`, or nil when the user dismissed the sheet. Only
  /// `PaymentSigner` may ask.
  func sign(
    _ hash: Data, with credential: Data, onSecurityKey: Bool, for request: PasskeyRequest
  ) async throws -> String? {
    #if DEBUG && targetEnvironment(simulator)
    if try await SoftwarePasskey.answers(request) {
      return try await SoftwarePasskey.sign(hash, with: credential, for: request, in: window)
    }
    #endif
    let answered = try await perform {
      [Self.only(credential, onSecurityKey: onSecurityKey, for: request, over: hash, prf: false)]
    }
    guard let answered else { return nil }
    guard let passkey = answered as? any ASAuthorizationPublicKeyCredentialAssertion else {
      throw Self.notAPasskey
    }
    return try Self.text(Self.signature(of: passkey))
  }

  /// Refuses before any sheet comes up on a phone with no passcode, where iOS would ask the person
  /// to set one up in place of the passkey sheet.
  private static func requirePasscode() throws {
    if passcodeMissing() { throw NoScreenLockException() }
  }

  private static func passcodeMissing() -> Bool {
    var error: NSError?
    if LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) { return false }
    return (error as? LAError)?.code == .passcodeNotSet
  }

  /// The answer to the requests `make` builds, as `perform` gives it. A failure on a phone with no
  /// passcode is the refusal for it: the check before the sheet and the sheet itself can disagree.
  private func performNeedingPasscode(
    _ make: () -> [ASAuthorizationRequest]
  ) async throws -> ASAuthorizationCredential? {
    do {
      return try await perform(make)
    } catch {
      if Self.passcodeMissing() { throw NoScreenLockException() }
      throw error
    }
  }

  /// Random: an account accepts a passkey's signature over a transaction's hash, so a challenge
  /// someone chose could be a payment.
  private static func challenge() -> Data {
    Data((0..<32).map { _ in UInt8.random(in: .min ... .max) })
  }

  /// The wallet's two salts, each in the slot the page reads it from.
  private static func salts(
    of request: PasskeyRequest
  ) -> ASAuthorizationPublicKeyCredentialPRFAssertionInput.InputValues {
    .saltInput1(Data(request.prfFirstSalt), saltInput2: Data(request.prfSecondSalt))
  }

  /// What a passkey signed, and its signature: the page's `PasskeySignature`.
  private static func signature(
    of passkey: any ASAuthorizationPublicKeyCredentialAssertion
  ) -> [String: String] {
    [
      "authenticatorData": passkey.rawAuthenticatorData.hex,
      "clientDataJSON": passkey.rawClientDataJSON.hex,
      "signature": passkey.signature.hex,
    ]
  }

  /// A new passkey on a security key. iOS gives a key's PRF as other devices do from 26.5 on: 26.4
  /// gave it still encrypted (WebKit bug 311099), a value that opens the account on that iPhone
  /// alone. The passkey is discoverable, as a sign-in that names no passkey finds no other, and a
  /// backup's excludes the sign-up passkey's key.
  private static func keyRegistration(
    userName: String, userHandle: Data, for request: PasskeyRequest, excluding signUp: Data?
  ) -> ASAuthorizationSecurityKeyPublicKeyCredentialRegistrationRequest {
    let provider = ASAuthorizationSecurityKeyPublicKeyCredentialProvider(
      relyingPartyIdentifier: request.rpId)
    let registration = provider.createCredentialRegistrationRequest(
      challenge: challenge(), displayName: userName, name: userName, userID: userHandle)
    // The account verifies a P-256 key alone.
    registration.credentialParameters = [.init(algorithm: .ES256)]
    registration.residentKeyPreference = .required
    if let signUp {
      registration.excludedCredentials = [
        KeyDescriptor(credentialID: signUp, transports: KeyDescriptor.Transport.allSupported)
      ]
    }
    registration.userVerificationPreference = .required
    if #available(iOS 26.5, *) { registration.prf = .inputValues(salts(of: request)) }
    return registration
  }

  /// A request for `credential` alone, over `challenge`: of a security key when `onSecurityKey`,
  /// else of this phone. With `prf`, it carries the wallet's salts, which a key takes from iOS 26.5
  /// on.
  private static func only(
    _ credential: Data, onSecurityKey: Bool, for request: PasskeyRequest, over challenge: Data,
    prf: Bool
  ) -> ASAuthorizationRequest {
    if onSecurityKey {
      let key = keyAssertion(for: request, over: challenge, allowing: credential)
      if prf, #available(iOS 26.5, *) { key.prf = .inputValues(salts(of: request)) }
      return key
    }
    let phone = assertion(for: request, over: challenge)
    phone.allowedCredentials = [
      ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: credential)
    ]
    if prf { phone.prf = .inputValues(salts(of: request)) }
    return phone
  }

  /// A security key's assertion over `challenge`, of `credential` alone when one is named.
  private static func keyAssertion(
    for request: PasskeyRequest, over challenge: Data, allowing credential: Data?
  ) -> ASAuthorizationSecurityKeyPublicKeyCredentialAssertionRequest {
    let provider = ASAuthorizationSecurityKeyPublicKeyCredentialProvider(
      relyingPartyIdentifier: request.rpId)
    let assertion = provider.createCredentialAssertionRequest(challenge: challenge)
    if let credential {
      // Over whichever way the phone reaches a key.
      assertion.allowedCredentials = [
        KeyDescriptor(credentialID: credential, transports: KeyDescriptor.Transport.allSupported)
      ]
    }
    assertion.userVerificationPreference = .required
    return assertion
  }

  private static func assertion(
    for request: PasskeyRequest, over challenge: Data
  ) -> ASAuthorizationPlatformPublicKeyCredentialAssertionRequest {
    let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(
      relyingPartyIdentifier: request.rpId)
    let assertion = provider.createCredentialAssertionRequest(challenge: challenge)
    // A PRF read without user verification is another secret, and an account accepts no
    // signature without it.
    assertion.userVerificationPreference = .required
    return assertion
  }

  /// The answer to the requests `make` builds, as `performOnce` gives it, asked once more with new
  /// requests when iOS has not verified the passkey domain for the app (`PasskeyRetry`). Throws
  /// `PasskeyUnverifiedException` when iOS fails both that way.
  private func perform(
    _ make: () -> [ASAuthorizationRequest]
  ) async throws -> ASAuthorizationCredential? {
    do {
      return try await PasskeyRetry().ask(
        { try await self.performOnce(make()) }, unverified: Self.unverified,
        inFront: { UIApplication.shared.applicationState == .active })
    } catch let unverified as PasskeyRetry.Unverified {
      throw PasskeyUnverifiedException().causedBy(unverified.cause)
    }
  }

  /// Whether iOS failed the request because it has not verified the passkey domain for the app. Its
  /// words: "Unable to verify webcredentials association of <app> with domain <domain>. Please try
  /// again in a few seconds."
  nonisolated private static func unverified(_ error: Error) -> Bool {
    guard (error as? ASAuthorizationError)?.code == .failed else { return false }
    let words = error as NSError
    return [words.localizedFailureReason, words.localizedDescription].contains {
      $0?.contains("webcredentials") == true
    }
  }

  /// The answer to one of `requests`, which iOS offers in one sheet, or nil when the user dismissed
  /// it.
  private func performOnce(
    _ requests: [ASAuthorizationRequest]
  ) async throws -> ASAuthorizationCredential? {
    let controller = ASAuthorizationController(authorizationRequests: requests)
    controller.delegate = self
    controller.presentationContextProvider = self
    self.controller = controller
    return try await withCheckedThrowingContinuation { continuation in
      answered = continuation
      controller.performRequests()
    }
  }

  private static var notAPasskey: Exception {
    Exception(
      name: "WalletEnginePasskeyAnswer",
      description: "iOS answered with something other than a passkey.")
  }

  func authorizationController(
    controller: ASAuthorizationController,
    didCompleteWithAuthorization authorization: ASAuthorization
  ) {
    finish(.success(authorization.credential))
  }

  func authorizationController(
    controller: ASAuthorizationController, didCompleteWithError error: Error
  ) {
    let dismissed = (error as? ASAuthorizationError)?.code == .canceled
    finish(dismissed ? .success(nil) : .failure(error))
  }

  func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
    window
  }

  private func finish(_ result: Result<ASAuthorizationCredential?, Error>) {
    controller = nil
    answered?.resume(with: result)
    answered = nil
  }

  /// An assertion's answer, from this phone or from a security key, as `ask` gives it.
  private static func asserted(_ credential: ASAuthorizationCredential?) throws -> Asked? {
    guard let credential else { return nil }
    switch credential {
    case let passkey as Passkey:
      let answer = try json(passkey, attachment(passkey.attachment), passkey.prf)
      return (answer, passkey.credentialID, false)
    case let passkey as KeyPasskey:
      var prf: ASAuthorizationPublicKeyCredentialPRFAssertionOutput?
      if #available(iOS 26.5, *) { prf = passkey.prf }
      return (try json(passkey, "cross-platform", prf), passkey.credentialID, true)
    default:
      throw notAPasskey
    }
  }

  /// The page's `PasskeyAssertion`: bytes as hex, and the credential id as base64url.
  private static func json(
    _ passkey: any ASAuthorizationPublicKeyCredentialAssertion, _ attachment: String,
    _ prf: ASAuthorizationPublicKeyCredentialPRFAssertionOutput?
  ) throws -> String {
    var answer = signature(of: passkey)
    answer["credentialId"] = passkey.credentialID.base64url
    answer["attachment"] = attachment
    if let name = passkey.userID, !name.isEmpty { answer["userHandle"] = name.hex }
    if let prf {
      answer["prfFirst"] = prf.first.bytes.hex
      if let second = prf.second { answer["prfSecond"] = second.bytes.hex }
    }
    return try text(answer)
  }

  /// The page's `PasskeyRegistration`: bytes as hex, and the credential id as base64url. The page
  /// reads the new key, its flags and its provider from the attestation object, and tells a
  /// security key by its `transports`.
  private static func json(
    created passkey: any ASAuthorizationPublicKeyCredentialRegistration, _ attachment: String,
    _ prf: ASAuthorizationPublicKeyCredentialPRFRegistrationOutput?, transports: [String]? = nil
  ) throws -> String {
    guard let attestation = passkey.rawAttestationObject else {
      throw Exception(
        name: "WalletEnginePasskeyAnswer",
        description: "iOS created a passkey but gave no attestation object for it.")
    }
    var answer: [String: Any] = [
      "credentialId": passkey.credentialID.base64url,
      "attestationObject": attestation.hex,
      "clientDataJSON": passkey.rawClientDataJSON.hex,
      "attachment": attachment,
    ]
    // A provider may create a passkey without evaluating the salts. The page then asks `read`.
    if let first = prf?.first { answer["prfFirst"] = first.bytes.hex }
    if let second = prf?.second { answer["prfSecond"] = second.bytes.hex }
    if let transports { answer["transports"] = transports }
    return try text(answer)
  }

  private static func attachment(_ attachment: ASAuthorizationPublicKeyCredentialAttachment)
    -> String
  {
    attachment == .platform ? "platform" : "cross-platform"
  }

  private static func text(_ fields: [String: Any]) throws -> String {
    String(decoding: try JSONSerialization.data(withJSONObject: fields), as: UTF8.self)
  }
}

extension SymmetricKey {
  fileprivate var bytes: Data {
    withUnsafeBytes { Data($0) }
  }
}

extension Data {
  /// Nil when `hex` is not whole bytes of hex.
  init?(hex: String) {
    guard hex.count.isMultiple(of: 2) else { return nil }
    var bytes = [UInt8]()
    var rest = Substring(hex)
    while !rest.isEmpty {
      guard let byte = UInt8(rest.prefix(2), radix: 16) else { return nil }
      bytes.append(byte)
      rest = rest.dropFirst(2)
    }
    self.init(bytes)
  }

  var hex: String {
    map { String(format: "%02x", $0) }.joined()
  }

  var base64url: String {
    base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  /// Nil when `base64url` is not base64url.
  init?(base64url: String) {
    var text = base64url.replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    text += String(repeating: "=", count: (4 - text.count % 4) % 4)
    self.init(base64Encoded: text)
  }
}
