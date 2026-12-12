import AuthenticationServices
import UIKit

/// Has iOS create a passkey for the page, once for each sign-up the user starts, and read the new
/// passkey's PRF once when its creation gave none (internal-docs/mobile/README.md, "Creating a passkey").
/// A backup passkey's request runs inside the sign-up's, with leave of its own.
@MainActor
final class PasskeyCreator {
  /// One confirmed request's leave to create a passkey and read it once.
  private final class Approval {
    /// Until when the request may ask for its one passkey. Nil once it has.
    var until: Date?
    /// The passkey the request created: the only one its read may name.
    var created: Data?
    var onSecurityKey = false
    var readOnce = false

    init(until: Date) {
      self.until = until
    }
  }

  private var signUp: Approval?
  /// A backup passkey's request, which runs while the sign-up waits for its second key.
  private var backup: Approval?
  /// The page asks for the passkey as soon as the request starts, so a sheet that comes up later
  /// was not asked for.
  private static let approvalLasts: TimeInterval = 120
  /// The page's `PasskeyRefused`: no sheet came up, as the phone has no passcode.
  static let noScreenLock = #"{"refused":"noScreenLock"}"#
  /// The page's `PasskeyRefused`: the person picked where the sign-up passkey already is.
  static let excluded = #"{"refused":"excluded"}"#

  /// Where this phone can make a backup passkey: iOS reads a security key's PRF from 26.4 on.
  nonisolated static var backupPlaces: [String] {
    if #available(iOS 26.4, *) { return ["securityKey", "manager"] }
    return ["manager"]
  }

  /// Runs a request the user has just confirmed, during which the page may create one passkey and
  /// read it once: a backup passkey when `backup`. Gives the page's reply and the passkey it
  /// created. One of each kind at a time.
  func approving(backup isBackup: Bool = false, _ request: () async throws -> String) async throws
    -> (reply: String, created: Data?)
  {
    let slot: ReferenceWritableKeyPath<PasskeyCreator, Approval?> = isBackup ? \.backup : \.signUp
    guard self[keyPath: slot] == nil else {
      throw Refused(errorDescription: "a request that creates a passkey is still running")
    }
    let approval = Approval(until: Date().addingTimeInterval(Self.approvalLasts))
    self[keyPath: slot] = approval
    defer { self[keyPath: slot] = nil }
    let reply = try await request()
    return (reply, approval.created)
  }

  /// A new passkey for the name and handle the page wrote, as the page's `PasskeyRegistration` in
  /// JSON, `null` when the user closed the sheet, or a `PasskeyRefused`.
  func create(_ ask: String, in window: UIWindow?) async throws -> String {
    guard let approval = backup ?? signUp, let until = approval.until, until > Date(),
      UIApplication.shared.applicationState == .active
    else { throw Refused(errorDescription: "no confirmed sign-up is waiting for a passkey") }
    approval.until = nil
    guard let request = PasskeyRequest.bundled, let window else {
      throw Refused(errorDescription: "this build cannot ask iOS for a passkey")
    }
    let named = try Creation(ask)
    guard (named.backup != nil) == (approval === backup) else {
      throw Refused(errorDescription: "only a backup passkey's request creates a backup passkey")
    }
    let made: (answer: String, credential: Data)?
    do {
      made = try await PasskeyPrompt(window: window).create(
        userName: named.userName, userHandle: named.userHandle, for: request, backup: named.backup)
    } catch is NoScreenLockException {
      return Self.noScreenLock
    } catch ASAuthorizationError.matchedExcludedCredential {
      return Self.excluded
    }
    guard let made else { return "null" }
    approval.created = made.credential
    approval.onSecurityKey = named.backup?.onSecurityKey == true
    return made.answer
  }

  /// The PRF of the passkey the running request created, as the page's `PasskeyAssertion` in
  /// JSON, or `null` when the user closed the sheet.
  func read(_ ask: String, in window: UIWindow?) async throws -> String {
    guard let approval = backup ?? signUp, let created = approval.created, !approval.readOnce,
      UIApplication.shared.applicationState == .active
    else { throw Refused(errorDescription: "no passkey was just created to read") }
    approval.readOnce = true
    let named = try? JSONDecoder().decode(Read.self, from: Data(ask.utf8))
    guard named?.credentialId == created.base64url else {
      throw Refused(errorDescription: "the page named another passkey than the one just created")
    }
    guard let request = PasskeyRequest.bundled, let window else {
      throw Refused(errorDescription: "this build cannot ask iOS for a passkey")
    }
    return try await PasskeyPrompt(window: window).read(
      created, onSecurityKey: approval.onSecurityKey, for: request) ?? "null"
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
