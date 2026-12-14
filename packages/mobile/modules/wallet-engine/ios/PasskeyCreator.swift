import UIKit

/// Has iOS create a passkey for the page, once for each sign-up the user starts, and read the new
/// passkey's PRF once when its creation gave none (internal-docs/mobile/README.md, "Creating a passkey").
@MainActor
final class PasskeyCreator {
  /// Until when the confirmed request may ask for its one passkey. Nil once it has.
  private var approvedUntil: Date?
  private var confirmed = false
  /// The passkey the running request created: the only one its read may name.
  private var created: Data?
  private var readOnce = false
  /// The page asks for the passkey as soon as the request starts, so a sheet that comes up later
  /// was not asked for.
  private static let approvalLasts: TimeInterval = 120
  /// The page's `PasskeyRefused`: no sheet came up, as the phone has no passcode.
  static let noScreenLock = #"{"refused":"noScreenLock"}"#
  /// The page's `PasskeyRefused`: no sheet came up, as iOS has not verified the passkey domain.
  static let unverifiedDomain = #"{"refused":"unverified"}"#
  /// Counts the confirmed requests, so a passkey asked for in an earlier one never marks a later one.
  private var approvals = 0
  /// iOS refused the running request's passkey: it has not verified the passkey domain for this app.
  private var unverified = false

  /// Runs a request the user has just confirmed, during which the page may create one passkey and
  /// read it once. Gives the page's reply, the passkey it created, and whether iOS refused it
  /// because it has not verified the passkey domain for this app. One at a time.
  func approving(_ request: () async throws -> String) async throws -> (
    reply: String, created: Data?, unverified: Bool
  ) {
    guard !confirmed else { throw Refused(errorDescription: "a sign-up is still running") }
    confirmed = true
    approvals += 1
    approvedUntil = Date().addingTimeInterval(Self.approvalLasts)
    defer {
      confirmed = false
      approvedUntil = nil
      created = nil
      readOnce = false
      unverified = false
    }
    let reply = try await request()
    return (reply, created, unverified)
  }

  /// A new passkey for the name and handle the page wrote, as the page's `PasskeyRegistration` in
  /// JSON, `null` when the user closed the sheet, `noScreenLock` on a phone with no passcode, or
  /// `unverifiedDomain` when iOS has not verified the passkey domain for this app.
  func create(_ ask: String, in window: UIWindow?) async throws -> String {
    guard let approvedUntil, approvedUntil > Date(),
      UIApplication.shared.applicationState == .active
    else { throw Refused(errorDescription: "no confirmed sign-up is waiting for a passkey") }
    self.approvedUntil = nil
    guard let request = PasskeyRequest.bundled, let window else {
      throw Refused(errorDescription: "this build cannot ask iOS for a passkey")
    }
    let named = try Creation(ask)
    let approval = approvals
    let made: (answer: String, credential: Data)?
    do {
      made = try await PasskeyPrompt(window: window).create(
        userName: named.userName, userHandle: named.userHandle, for: request)
    } catch is NoScreenLockException {
      return Self.noScreenLock
    } catch is PasskeyUnverifiedException {
      if confirmed, approvals == approval { unverified = true }
      return Self.unverifiedDomain
    }
    guard let made else { return "null" }
    created = made.credential
    return made.answer
  }

  /// The PRF of the passkey the running request created, as the page's `PasskeyAssertion` in
  /// JSON, or `null` when the user closed the sheet.
  func read(_ ask: String, in window: UIWindow?) async throws -> String {
    guard confirmed, let created, !readOnce, UIApplication.shared.applicationState == .active
    else { throw Refused(errorDescription: "no passkey was just created to read") }
    readOnce = true
    let named = try? JSONDecoder().decode(Read.self, from: Data(ask.utf8))
    guard named?.credentialId == created.base64url else {
      throw Refused(errorDescription: "the page named another passkey than the one just created")
    }
    guard let request = PasskeyRequest.bundled, let window else {
      throw Refused(errorDescription: "this build cannot ask iOS for a passkey")
    }
    return try await PasskeyPrompt(window: window).read(created, for: request) ?? "null"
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
