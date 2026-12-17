import ExpoModulesCore
import UIKit

/// Has the passkey that signed in sign a transaction's hash for the page, once for each payment
/// the user confirms (internal-docs/mobile/README.md, "Signing a payment").
@MainActor
final class PaymentSigner {
  /// The passkey that signed in. The page never names one.
  var credential: Data?
  private let payments = SignatureWindow()

  /// Runs a request the user has just confirmed, during which the page may ask for one
  /// signature. One at a time: a second would take the first one's approval.
  func approving<T>(_ request: () async throws -> T) async throws -> T {
    let payment = try payments.confirm()
    defer { payments.end(payment) }
    return try await request()
  }

  /// The signature over `hash` as the page's `PasskeySignature` in JSON, or `null` when the user
  /// closed the sheet. An alert from iOS, the notification shade or Control Center can take the
  /// app out of the front just before it: the sheet then waits for the app's return, in the
  /// window it is in by then.
  func sign(_ hash: String, in window: () -> UIWindow?) async throws -> String {
    try await payments.sign(
      inFront: { UIApplication.shared.applicationState == .active },
      wait: { try await Task.sleep(for: .milliseconds(250)) }
    ) {
      guard let credential, let request = PasskeyRequest.bundled, let window = window(),
        let hash = Data(hex: hash), hash.count == 32
      else { throw Refused(errorDescription: "this build has no passkey to sign with") }
      return try await PasskeyPrompt(window: window).sign(
        hash, with: credential, onSecurityKey: SecurityKeyPasskeys.holds(credential), for: request)
        ?? "null"
    }
  }

  /// What iOS shows under Touch ID while the phone key signs. Face ID shows the app's own words.
  static let phoneKeyReason = "Approve payment"

  /// The signature over a hash of the phone key in a slot, which `asked` names in JSON, as `sign`
  /// gives the passkey's, from the same window: each payment has one signature, from either key.
  /// `null` when the user closed the sheet. While Face ID or Touch ID can't approve the key, it
  /// answers `PhoneKey.unavailableAnswer` and leaves the signature to the passkey.
  func signPhoneKey(_ asked: String) async throws -> String {
    guard let ask = try? JSONDecoder().decode(PhoneKeyAsk.self, from: Data(asked.utf8)),
      let slot = PhoneKeySlot(ask.slot)
    else { throw Refused(errorDescription: "a phone key's signature names its slot and hash") }
    return try await payments.sign(
      inFront: { UIApplication.shared.applicationState == .active },
      wait: { try await Task.sleep(for: .milliseconds(250)) },
      made: { $0 != PhoneKey.unavailableAnswer }
    ) {
      guard let request = PasskeyRequest.bundled, let hash = Data(hex: ask.hash) else {
        throw Refused(errorDescription: "this build has no passkey domain to sign for")
      }
      return try await PhoneKey.sign(
        hash, in: slot, rpId: request.rpId, reason: Self.phoneKeyReason) ?? "null"
    }
  }

  /// What the page asks the phone key to sign: the slot whose key signs, and the hash as hex.
  private struct PhoneKeyAsk: Decodable {
    let slot: String
    let hash: String
  }

  struct Refused: LocalizedError {
    let errorDescription: String?
  }
}
