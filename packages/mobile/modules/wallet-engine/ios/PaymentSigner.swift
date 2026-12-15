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

  struct Refused: LocalizedError {
    let errorDescription: String?
  }
}
