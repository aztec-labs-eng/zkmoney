import ExpoModulesCore
import UIKit

/// Has the passkey that signed in sign a transaction's hash for the page, once for each payment
/// the user confirms (docs/mobile/README.md, "Signing a payment").
@MainActor
final class PaymentSigner {
  /// The passkey that signed in. The page never names one.
  var credential: Data?
  /// Until when the confirmed payment may have its one signature. Nil once it has it.
  private var approvedUntil: Date?
  private var confirmed = false
  /// A payment is built in seconds, so a sheet that comes up later was not asked for.
  private static let approvalLasts: TimeInterval = 120

  /// Runs a request the user has just confirmed, during which the page may ask for one
  /// signature. One at a time: a second would take the first one's approval.
  func approving<T>(_ request: () async throws -> T) async throws -> T {
    guard !confirmed else {
      throw Refused(errorDescription: "a confirmed payment is still running")
    }
    confirmed = true
    approvedUntil = Date().addingTimeInterval(Self.approvalLasts)
    defer {
      confirmed = false
      approvedUntil = nil
    }
    return try await request()
  }

  /// The signature over `hash` as the page's `PasskeySignature` in JSON, or `null` when the user
  /// closed the sheet.
  func sign(_ hash: String, in window: UIWindow?) async throws -> String {
    guard let approvedUntil, approvedUntil > Date(),
      UIApplication.shared.applicationState == .active
    else { throw Refused(errorDescription: "no confirmed payment is waiting for a signature") }
    self.approvedUntil = nil
    guard let credential, let request = PasskeyRequest.bundled, let window,
      let hash = Data(hex: hash), hash.count == 32
    else { throw Refused(errorDescription: "this build has no passkey to sign with") }
    return try await PasskeyPrompt(window: window).sign(hash, with: credential, for: request)
      ?? "null"
  }

  struct Refused: LocalizedError {
    let errorDescription: String?
  }
}
