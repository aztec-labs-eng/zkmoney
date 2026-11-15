import AuthenticationServices
import CryptoKit
import ExpoModulesCore
import UIKit

/// Asks iOS for a passkey of the build's domain, and gives the passkey's answer as the page
/// reads it, in JSON.
@MainActor
final class PasskeyPrompt: NSObject, ASAuthorizationControllerDelegate,
  ASAuthorizationControllerPresentationContextProviding
{
  private let window: UIWindow
  /// Nothing else keeps the controller alive until it calls back.
  private var controller: ASAuthorizationController?
  private var answered: CheckedContinuation<Passkey?, Error>?
  private typealias Passkey = ASAuthorizationPlatformPublicKeyCredentialAssertion

  init(window: UIWindow) {
    self.window = window
  }

  /// A sign-in: the passkey's answer as the page's `PasskeyAssertion`, with the passkey's id, or
  /// nil when the user dismissed the sheet.
  func ask(_ request: PasskeyRequest) async throws -> (answer: String, credential: Data)? {
    // Random: an account accepts a passkey's signature over a transaction's hash, so a
    // challenge someone chose could be a payment.
    let challenge = Data((0..<32).map { _ in UInt8.random(in: .min ... .max) })
    let assertion = Self.assertion(for: request, over: challenge)
    assertion.prf = .inputValues(
      .saltInput1(Data(request.prfFirstSalt), saltInput2: Data(request.prfSecondSalt)))
    guard let passkey = try await perform(assertion) else { return nil }
    return (try Self.json(passkey), passkey.credentialID)
  }

  /// `credential`'s signature over a transaction's hash, as the page's `PasskeySignature`, or
  /// nil when the user dismissed the sheet. Only `PaymentSigner` may ask.
  func sign(
    _ hash: Data, with credential: Data, for request: PasskeyRequest
  ) async throws -> String? {
    let assertion = Self.assertion(for: request, over: hash)
    assertion.allowedCredentials = [
      ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: credential)
    ]
    guard let passkey = try await perform(assertion) else { return nil }
    return try Self.text(Self.signature(of: passkey))
  }

  /// What a passkey signed, and its signature: the page's `PasskeySignature`.
  private static func signature(of passkey: Passkey) -> [String: String] {
    [
      "authenticatorData": passkey.rawAuthenticatorData.hex,
      "clientDataJSON": passkey.rawClientDataJSON.hex,
      "signature": passkey.signature.hex,
    ]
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

  private func perform(
    _ assertion: ASAuthorizationPlatformPublicKeyCredentialAssertionRequest
  ) async throws -> Passkey? {
    let controller = ASAuthorizationController(authorizationRequests: [assertion])
    controller.delegate = self
    controller.presentationContextProvider = self
    self.controller = controller
    return try await withCheckedThrowingContinuation { continuation in
      answered = continuation
      controller.performRequests()
    }
  }

  func authorizationController(
    controller: ASAuthorizationController,
    didCompleteWithAuthorization authorization: ASAuthorization
  ) {
    guard let passkey = authorization.credential as? Passkey else {
      finish(
        .failure(
          Exception(
            name: "WalletEnginePasskeyAnswer",
            description: "iOS answered with something other than a passkey.")))
      return
    }
    finish(.success(passkey))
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

  private func finish(_ result: Result<Passkey?, Error>) {
    controller = nil
    answered?.resume(with: result)
    answered = nil
  }

  /// The page's `PasskeyAssertion`: bytes as hex, and the credential id as base64url.
  private static func json(_ passkey: Passkey) throws -> String {
    var answer = signature(of: passkey)
    answer["credentialId"] = passkey.credentialID.base64url
    answer["attachment"] = passkey.attachment == .platform ? "platform" : "cross-platform"
    if let name = passkey.userID, !name.isEmpty { answer["userHandle"] = name.hex }
    if let prf = passkey.prf {
      answer["prfFirst"] = prf.first.withUnsafeBytes { Data($0) }.hex
      if let second = prf.second {
        answer["prfSecond"] = second.withUnsafeBytes { Data($0) }.hex
      }
    }
    return try text(answer)
  }

  private static func text(_ fields: [String: String]) throws -> String {
    String(decoding: try JSONSerialization.data(withJSONObject: fields), as: UTF8.self)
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

  fileprivate var hex: String {
    map { String(format: "%02x", $0) }.joined()
  }

  fileprivate var base64url: String {
    base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
