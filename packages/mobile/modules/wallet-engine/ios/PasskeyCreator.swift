import UIKit

/// Has iOS create a passkey for the page, once for each sign-up the user starts, and read the new
/// passkey's PRF once when its creation gave none (internal-docs/mobile/README.md, "Creating a passkey").
@MainActor
final class PasskeyCreator {
  private let leave = PasskeyLeave()
  /// The page's `PasskeyRefused`: no sheet came up, as the phone has no passcode.
  static let noScreenLock = #"{"refused":"noScreenLock"}"#
  /// The page's `PasskeyRefused`: no sheet came up, as iOS has not verified the passkey domain.
  static let unverifiedDomain = #"{"refused":"unverified"}"#

  /// Runs a request the user has just confirmed, during which the page may create one passkey and
  /// read it once. Gives the page's reply, the passkey it created, and whether iOS refused to
  /// create it, as it has not verified the passkey domain for this app. One at a time.
  func approving(_ request: () async throws -> String) async throws -> (
    reply: String, created: Data?, unverified: Bool
  ) {
    try await leave.approving(request)
  }

  /// A new passkey for the name and handle the page wrote, as the page's `PasskeyRegistration` in
  /// JSON, `null` when the user closed the sheet, `noScreenLock` on a phone with no passcode, or
  /// `unverifiedDomain` when iOS has not verified the passkey domain for this app.
  func create(_ ask: String, in window: UIWindow?) async throws -> String {
    let approval = try leave.create(inFront: UIApplication.shared.applicationState == .active)
    guard let request = PasskeyRequest.bundled, let window else {
      throw Refused(errorDescription: "this build cannot ask iOS for a passkey")
    }
    let named = try Creation(ask)
    let made: PasskeyPrompt.Asked?
    do {
      made = try await PasskeyPrompt(window: window).create(
        userName: named.userName, userHandle: named.userHandle, for: request)
    } catch is NoScreenLockException {
      return Self.noScreenLock
    } catch is PasskeyUnverifiedException {
      leave.unverified(approval)
      return Self.unverifiedDomain
    }
    guard let made else { return "null" }
    leave.made(made.credential, onSecurityKey: made.onSecurityKey, for: approval)
    if made.onSecurityKey { SecurityKeyPasskeys.remember(made.credential) }
    return made.answer
  }

  /// The PRF of the passkey the running request created, as the page's `PasskeyAssertion` in
  /// JSON, or `null` when the user closed the sheet. It waits for the app to be back in front, in
  /// the window it is in by then.
  func read(_ ask: String, in window: () -> UIWindow?) async throws -> String {
    let named = try? JSONDecoder().decode(Read.self, from: Data(ask.utf8))
    let (created, onSecurityKey) = try await leave.read(
      named.flatMap { Data(base64url: $0.credentialId) },
      inFront: { UIApplication.shared.applicationState == .active },
      wait: { try await Task.sleep(for: .milliseconds(250)) })
    guard let request = PasskeyRequest.bundled, let window = window() else {
      throw Refused(errorDescription: "this build cannot ask iOS for a passkey")
    }
    return try await PasskeyPrompt(window: window).read(
      created, onSecurityKey: onSecurityKey, for: request) ?? "null"
  }

  /// What the page creates a passkey with: the name, and the handle it wrote, in hex.
  private struct Creation {
    let userName: String
    let userHandle: Data

    init(_ json: String) throws {
      struct Fields: Decodable {
        let userName: String
        let userHandle: String
      }
      let fields = try JSONDecoder().decode(Fields.self, from: Data(json.utf8))
      // WebAuthn's limit on a user handle.
      guard !fields.userName.isEmpty, let handle = Data(hex: fields.userHandle),
        (1...64).contains(handle.count)
      else {
        throw Refused(errorDescription: "the page asked for a passkey without a name and handle")
      }
      userName = fields.userName
      userHandle = handle
    }
  }

  /// The passkey the page reads: the one it was just given.
  private struct Read: Decodable {
    let credentialId: String
  }

  struct Refused: LocalizedError {
    let errorDescription: String?
  }
}
