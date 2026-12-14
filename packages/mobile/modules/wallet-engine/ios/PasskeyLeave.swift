import Foundation

/// The leave a sign-up the user has just confirmed gives the page: create one passkey, then read
/// that passkey's PRF once (internal-docs/mobile/README.md, "Creating a passkey"). It uses
/// Foundation alone, so a test drives it on virtual time. Android's `PasskeyCreator.kt` follows the
/// same rule.
@MainActor
final class PasskeyLeave {
  /// The page asks for the passkey as soon as the request starts, and for the read as soon as the
  /// passkey is made, so a sheet that comes up later was not asked for.
  static let lasts: TimeInterval = 120

  /// One confirmed request's leave.
  final class Approval {
    /// Until when the request may ask for its one passkey, then for its one read.
    fileprivate var until: Date
    fileprivate var asked = false
    /// The passkey the request created: the only one its read may name.
    fileprivate var created: Data?
    fileprivate var read = false

    fileprivate init(until: Date) {
      self.until = until
    }
  }

  private let now: () -> Date
  private var running: Approval?

  init(now: @escaping () -> Date = Date.init) {
    self.now = now
  }

  /// Runs a request the user has just confirmed, and gives its reply and the passkey it created.
  /// One at a time.
  func approving(_ request: () async throws -> String) async throws
    -> (reply: String, created: Data?)
  {
    guard running == nil else { throw Refused(errorDescription: "a sign-up is still running") }
    let approval = Approval(until: now().addingTimeInterval(Self.lasts))
    running = approval
    defer { running = nil }
    let reply = try await request()
    return (reply, approval.created)
  }

  /// Takes the running request's one passkey. The sheet comes up only while the app is in front.
  func create(inFront: Bool) throws -> Approval {
    guard let approval = running, !approval.asked, now() < approval.until, inFront else {
      throw Refused(errorDescription: "no confirmed sign-up is waiting for a passkey")
    }
    approval.asked = true
    return approval
  }

  /// The passkey iOS has just created for `approval`, which the page may read within the same
  /// length of time from now.
  func made(_ credential: Data, for approval: Approval) {
    approval.created = credential
    approval.until = now().addingTimeInterval(Self.lasts)
  }

  /// Takes the one read of the passkey the running request created, which the page names as
  /// `named`, and gives that passkey. iOS makes the app active again only after the creation's
  /// sheet has gone, and the page asks for the read at once. So while the app is not in front, the
  /// read calls `wait` between looks, until the app is back or the window runs out. A read whose
  /// request ended while it waited is refused.
  func read(
    _ named: Data?, inFront: () -> Bool, wait: () async throws -> Void
  ) async throws -> Data {
    guard let approval = running, let created = approval.created, !approval.read,
      now() < approval.until
    else { throw Self.noRead }
    approval.read = true
    guard named == created else {
      throw Refused(errorDescription: "the page named another passkey than the one just created")
    }
    let open = { self.running === approval && self.now() < approval.until }
    while !inFront() {
      guard open() else { throw Self.noRead }
      try await wait()
    }
    guard open() else { throw Self.noRead }
    return created
  }

  private static let noRead = Refused(errorDescription: "no passkey was just created to read")

  struct Refused: LocalizedError {
    let errorDescription: String?
  }
}
