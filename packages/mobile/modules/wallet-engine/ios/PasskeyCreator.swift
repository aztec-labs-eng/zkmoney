import AuthenticationServices
import UIKit

/// Has iOS create a passkey for the page, once for each sign-up the user starts, and read the new
/// passkey's PRF once when its creation gave none (internal-docs/mobile/README.md, "Creating a passkey").
/// A backup passkey's request runs inside the sign-up's, with leave of its own.
@MainActor
final class PasskeyCreator {
  private let leave = PasskeyLeave()
  /// The page's `PasskeyRefused`: no sheet came up, as the phone has no passcode.
  static let noScreenLock = #"{"refused":"noScreenLock"}"#
  /// The page's `PasskeyRefused`: no sheet came up, as iOS has not verified the passkey domain.
  static let unverifiedDomain = #"{"refused":"unverified"}"#
  /// The page's `PasskeyRefused`: the person picked where the sign-up passkey already is.
  static let excluded = #"{"refused":"excluded"}"#

  /// Where this phone can make a backup passkey: a security key from iOS 26.5 on, when the sign-up
  /// sheet offers one too (`PasskeyPrompt.keyRegistration`).
  nonisolated static var backupPlaces: [String] {
    if #available(iOS 26.5, *) { return ["securityKey", "manager"] }
    return ["manager"]
  }

  /// Runs a request the user has just confirmed, during which the page may create one passkey and
  /// read it once: a backup passkey when `backup`. Gives the page's reply, the passkey it created,
  /// and whether iOS refused to create it, as it has not verified the passkey domain for this app.
  /// One of each kind at a time.
  func approving(backup isBackup: Bool = false, _ request: () async throws -> String) async throws
    -> (reply: String, created: Data?, unverified: Bool)
  {
    try await leave.approving(backup: isBackup, request)
  }

  /// A new passkey for the name and handle the page wrote, as the page's `PasskeyRegistration` in
  /// JSON, `null` when the user closed the sheet, or a `PasskeyRefused`: `noScreenLock` on a phone
  /// with no passcode, `unverifiedDomain` when iOS has not verified the passkey domain for this app,
  /// or `excluded` when a backup's place already holds the sign-up passkey.
  func create(_ ask: String, in window: UIWindow?) async throws -> String {
    let approval = try leave.create(inFront: UIApplication.shared.applicationState == .active)
    guard let request = PasskeyRequest.bundled, let window else {
      throw Refused(errorDescription: "this build cannot ask iOS for a passkey")
    }
    let named = try Creation(ask)
    guard (named.backup != nil) == approval.backup else {
      throw Refused(errorDescription: "the page asked for another kind of passkey than this request creates")
    }
    let made: PasskeyPrompt.Asked?
    do {
      made = try await PasskeyPrompt(window: window).create(
        userName: named.userName, userHandle: named.userHandle, for: request, backup: named.backup)
    } catch is NoScreenLockException {
      return Self.noScreenLock
    } catch is PasskeyUnverifiedException {
      leave.unverified(approval)
      return Self.unverifiedDomain
    } catch ASAuthorizationError.matchedExcludedCredential {
      return Self.excluded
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

  /// What the page creates a passkey with: the name, the handle it wrote, in hex, and for a backup
  /// passkey, where it goes and the sign-up passkey's id, in base64url.
  private struct Creation {
    let userName: String
    let userHandle: Data
    let backup: PasskeyBackup?

    init(_ json: String) throws {
      struct Backup: Decodable {
        let exclude: String
        let `where`: String
      }
      struct Fields: Decodable {
        let userName: String
        let userHandle: String
        let backup: Backup?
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
      guard let asked = fields.backup else {
        backup = nil
        return
      }
      // WebAuthn's limits on a credential id.
      guard PasskeyCreator.backupPlaces.contains(asked.where),
        let exclude = Data(base64url: asked.exclude), (16...1023).contains(exclude.count)
      else {
        throw Refused(errorDescription: "the page asked for a backup passkey this phone can't make")
      }
      backup = PasskeyBackup(exclude: exclude, onSecurityKey: asked.where == "securityKey")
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
