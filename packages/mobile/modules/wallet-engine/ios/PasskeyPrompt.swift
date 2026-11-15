import AuthenticationServices
import CryptoKit
import ExpoModulesCore
import UIKit

/// Asks iOS for a passkey of the build's domain, and gives the passkey's answer as the page's
/// `PasskeyAssertion`, in JSON.
@available(iOS 18.0, *)
@MainActor
final class PasskeyPrompt: NSObject, ASAuthorizationControllerDelegate,
  ASAuthorizationControllerPresentationContextProviding
{
  private let window: UIWindow
  /// Nothing else keeps the controller alive until it calls back.
  private var controller: ASAuthorizationController?
  private var answered: CheckedContinuation<String?, Error>?

  init(window: UIWindow) {
    self.window = window
  }

  /// The passkey's answer, or nil when the user dismissed the sheet.
  func ask(_ request: PasskeyRequest) async throws -> String? {
    let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(
      relyingPartyIdentifier: request.rpId)
    // Random: an account accepts a passkey's signature over a transaction's hash, so a
    // challenge someone chose could be a payment.
    let challenge = Data((0..<32).map { _ in UInt8.random(in: .min ... .max) })
    let assertion = provider.createCredentialAssertionRequest(challenge: challenge)
    // A PRF read without user verification is another secret, and the page refuses it.
    assertion.userVerificationPreference = .required
    assertion.prf = .inputValues(
      .saltInput1(Data(request.prfFirstSalt), saltInput2: Data(request.prfSecondSalt)))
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
    guard
      let passkey = authorization.credential
        as? ASAuthorizationPlatformPublicKeyCredentialAssertion
    else {
      finish(
        .failure(
          Exception(
            name: "WalletEnginePasskeyAnswer",
            description: "iOS answered with something other than a passkey.")))
      return
    }
    finish(Result { try Self.json(passkey) })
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

  private func finish(_ result: Result<String?, Error>) {
    controller = nil
    answered?.resume(with: result)
    answered = nil
  }

  /// The page's `PasskeyAssertion`: bytes as hex, and the credential id as base64url.
  private static func json(
    _ passkey: ASAuthorizationPlatformPublicKeyCredentialAssertion
  ) throws -> String {
    var answer = [
      "credentialId": passkey.credentialID.base64url,
      "authenticatorData": passkey.rawAuthenticatorData.hex,
      "clientDataJSON": passkey.rawClientDataJSON.hex,
      "signature": passkey.signature.hex,
      "attachment": passkey.attachment == .platform ? "platform" : "cross-platform",
    ]
    if let name = passkey.userID, !name.isEmpty { answer["userHandle"] = name.hex }
    if let prf = passkey.prf {
      answer["prfFirst"] = prf.first.withUnsafeBytes { Data($0) }.hex
      if let second = prf.second {
        answer["prfSecond"] = second.withUnsafeBytes { Data($0) }.hex
      }
    }
    return String(decoding: try JSONSerialization.data(withJSONObject: answer), as: UTF8.self)
  }
}

extension Data {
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
