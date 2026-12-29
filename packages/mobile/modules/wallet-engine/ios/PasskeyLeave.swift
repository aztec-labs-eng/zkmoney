import Foundation

/// The leave a request the user has just confirmed gives the page: create one passkey, then read
/// that passkey's PRF once (internal-docs/mobile/README.md, "Creating a passkey"). A backup
/// passkey's request runs inside the sign-up's, with leave of its own. It uses Foundation alone, so
/// a test drives it on virtual time. Android's `PasskeyCreator.kt` follows the same rule. It also
/// marks a request whose passkey iOS refused to create for an unverified passkey domain, which
/// only iOS reports.
@MainActor
final class PasskeyLeave {
  /// The page asks for the passkey as soon as the request starts, and for the read as soon as the
  /// passkey is made, so a sheet that comes up later was not asked for.
  static let lasts: TimeInterval = 120

  /// One confirmed request's leave.
  final class Approval {
    let backup: Bool
    /// Until when the request may ask for its one passkey, then for its one read.
    fileprivate var until: Date
    fileprivate var asked = false
    /// The passkey the request created: the only one its read may name.
    fileprivate var created: Data?
    fileprivate var onSecurityKey = false
    fileprivate var read = false
    /// iOS refused to create the request's passkey, as it has not verified the passkey domain.
    fileprivate var unverified = false

    fileprivate init(backup: Bool, until: Date) {
      self.backup = backup
      self.until = until
    }
  }

  private let now: () -> Date
  private var signUp: Approval?
  /// A backup passkey's request, which runs while the sign-up waits for its second key.
  private var backup: Approval?

  init(now: @escaping () -> Date = Date.init) {
    self.now = now
  }

  /// Runs a request the user has just confirmed, a backup passkey's when `backup`, and gives its
  /// reply, the passkey it created, and whether iOS refused to create it, as it has not verified the
  /// passkey domain. One of each kind at a time.
  func approving(backup isBackup: Bool = false, _ request: () async throws -> String) async throws
    -> (reply: String, created: Data?, unverified: Bool)
  {
    let slot: ReferenceWritableKeyPath<PasskeyLeave, Approval?> = isBackup ? \.backup : \.signUp
    guard self[keyPath: slot] == nil else {
      throw Refused(errorDescription: "a request that creates a passkey is still running")
    }
    let approval = Approval(backup: isBackup, until: now().addingTimeInterval(Self.lasts))
    self[keyPath: slot] = approval
    defer { self[keyPath: slot] = nil }
    let reply = try await request()
    return (reply, approval.created, approval.unverified)
  }

  /// Takes the running request's one passkey, the backup passkey's request's while one runs. The
  /// sheet comes up only while the app is in front.
  func create(inFront: Bool) throws -> Approval {
    guard let approval = backup ?? signUp, !approval.asked, now() < approval.until, inFront else {
      throw Refused(errorDescription: "no confirmed sign-up is waiting for a passkey")
    }
    approval.asked = true
    return approval
  }

  /// iOS refused to create `approval`'s passkey before any sheet came up, as it has not verified
  /// the passkey domain for this app.
  func unverified(_ approval: Approval) {
    approval.unverified = true
  }

  /// The passkey iOS has just created for `approval`, on this phone or on a security key, which the
  /// page may read within the same length of time from now.
  func made(_ credential: Data, onSecurityKey: Bool, for approval: Approval) {
    approval.created = credential
    approval.onSecurityKey = onSecurityKey
    approval.until = now().addingTimeInterval(Self.lasts)
  }

  /// Takes the one read of the passkey the running request created, which the page names as
  /// `named`, and gives that passkey and whether it is on a security key. iOS makes the app active
  /// again only after the creation's sheet has gone, and the page asks for the read at once. So
  /// while the app is not in front, the read calls `wait` between looks, until the app is back or
  /// the window runs out. A read whose request ended while it waited is refused.
  func read(
    _ named: Data?, inFront: () -> Bool, wait: () async throws -> Void
  ) async throws -> (credential: Data, onSecurityKey: Bool) {
    guard let approval = backup ?? signUp, let created = approval.created, !approval.read,
      now() < approval.until
    else { throw Self.noRead }
    approval.read = true
    guard named == created else {
      throw Refused(errorDescription: "the page named another passkey than the one just created")
    }
    let open = { (self.backup ?? self.signUp) === approval && self.now() < approval.until }
    while !inFront() {
      guard open() else { throw Self.noRead }
      try await wait()
    }
    guard open() else { throw Self.noRead }
    return (created, approval.onSecurityKey)
  }

  private static let noRead = Refused(errorDescription: "no passkey was just created to read")

  struct Refused: LocalizedError {
    let errorDescription: String?
  }
}
