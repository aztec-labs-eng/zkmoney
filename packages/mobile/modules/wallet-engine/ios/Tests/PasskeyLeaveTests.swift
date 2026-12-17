import XCTest

@testable import WalletEngine

/// The leave a confirmed sign-up gives the page (internal-docs/mobile/README.md, "Creating a
/// passkey"), on virtual time. The person confirms at 0 s, the page asks for the passkey at once,
/// and iOS hands it back at 30 s. Each read case checks the reply and when its sheet came up.
@MainActor
final class PasskeyLeaveTests: XCTestCase {
  private var time: TimeInterval = 0
  private var away: (TimeInterval) -> Bool = { _ in false }
  private var reads: [TimeInterval] = []
  private lazy var leave = PasskeyLeave(now: { [unowned self] in Date(timeIntervalSince1970: time) })
  private let passkey = Data(repeating: 1, count: 16)

  /// The passkey created at 30 s for the request that runs.
  private func create(onSecurityKey: Bool = false) throws {
    let approval = try leave.create(inFront: !away(time))
    time = 30
    leave.made(passkey, onSecurityKey: onSecurityKey, for: approval)
  }

  /// The page's read of `named`, which waits a second between looks, and fails rather than hangs
  /// once it has waited far past any window.
  private func read(_ named: Data? = nil) async -> String {
    do {
      let read = try await leave.read(
        named ?? passkey,
        inFront: { [unowned self] in !away(time) },
        wait: { [unowned self] in
          time += 1
          if time > 1_000 { throw PasskeyLeave.Refused(errorDescription: "never stopped waiting") }
        })
      reads.append(time)
      guard read.credential == passkey else { return "read another" }
      return read.onSecurityKey ? "read on a security key" : "read"
    } catch {
      return "refused at \(Int(time)) s: \((error as? LocalizedError)?.errorDescription ?? "\(error)")"
    }
  }

  private let noRead = "no passkey was just created to read"

  func testReadInFront() async throws {
    let reply = try await leave.approving {
      try create()
      return await read()
    }
    XCTAssertEqual(reply.reply, "read")
    XCTAssertEqual(reply.created, passkey)
    XCTAssertEqual(reads, [30])
  }

  /// A sign-up's passkey made on a security key is read on that key.
  func testReadOnTheSecurityKeyItWasMadeOn() async throws {
    let reply = try await leave.approving {
      try create(onSecurityKey: true)
      return await read()
    }
    XCTAssertEqual(reply.reply, "read on a security key")
    XCTAssertEqual(reads, [30])
  }

  /// The page asks for the read as the creation's sheet goes, and iOS makes the app active again
  /// a moment later.
  func testReadWaitsForTheAppAfterTheSheet() async throws {
    let reply = try await leave.approving {
      try create()
      away = { $0 < 31 }
      return await read()
    }
    XCTAssertEqual(reply.reply, "read")
    XCTAssertEqual(reads, [31])
  }

  /// The read's window starts at the creation, so it outlasts the confirm's.
  func testReadWaitsWhileTheAppIsAway() async throws {
    let reply = try await leave.approving {
      try create()
      away = { $0 < 140 }
      return await read()
    }
    XCTAssertEqual(reply.reply, "read")
    XCTAssertEqual(reads, [140])
  }

  func testReadWindowRunsOutWhileAway() async throws {
    let reply = try await leave.approving {
      try create()
      away = { _ in true }
      return await read()
    }
    XCTAssertEqual(reply.reply, "refused at 150 s: \(noRead)")
    XCTAssertEqual(reads, [])
  }

  func testOneReadOfThePasskeyCreated() async throws {
    let replies = try await leave.approving {
      let before = await read()
      try create()
      let other = await read(Data(repeating: 2, count: 16))
      let again = await read()
      return [before, other, again].joined(separator: "; ")
    }
    XCTAssertEqual(
      replies.reply,
      "refused at 0 s: \(noRead); refused at 30 s: the page named another passkey than the one just created; refused at 30 s: \(noRead)"
    )
    XCTAssertEqual(reads, [])
  }

  func testNoReadOnceTheRequestEnds() async throws {
    _ = try await leave.approving {
      try create()
      return ""
    }
    let reply = await read()
    XCTAssertEqual(reply, "refused at 30 s: \(noRead)")
  }

  /// The sign-up's request ends while its read waits for the app.
  func testNoReadOnceTheRequestEndsWhileItWaits() async throws {
    var waiting: CheckedContinuation<Void, Never>?
    var reading: Task<String, Never>?
    let parked = try await leave.approving {
      try create()
      away = { _ in true }
      reading = Task { [unowned self] in
        do {
          _ = try await leave.read(
            passkey, inFront: { [unowned self] in !away(time) },
            wait: { await withCheckedContinuation { waiting = $0 } })
          return "read"
        } catch {
          return (error as? LocalizedError)?.errorDescription ?? "\(error)"
        }
      }
      // The read parks on its first wait, unless it ends at once.
      for _ in 0..<1000 where waiting == nil { await Task.yield() }
      return waiting == nil ? "never waited" : "waiting"
    }
    XCTAssertEqual(parked.reply, "waiting")
    away = { _ in false }
    waiting?.resume()
    let reply = await reading!.value
    XCTAssertEqual(reply, noRead)
  }

  func testOneCreationInFrontWithinTheWindow() async throws {
    let refused = "no confirmed sign-up is waiting for a passkey"
    let replies = try await leave.approving {
      var replies: [String] = []
      for (at, front) in [(10.0, false), (130.0, true)] {
        time = at
        do {
          _ = try leave.create(inFront: front)
          replies.append("created")
        } catch {
          replies.append((error as? LocalizedError)?.errorDescription ?? "\(error)")
        }
      }
      return replies.joined(separator: "; ")
    }
    XCTAssertEqual(replies.reply, "\(refused); \(refused)")
    time = 0
    let twice = try await leave.approving {
      _ = try leave.create(inFront: true)
      return (try? leave.create(inFront: true)) == nil ? "refused" : "created"
    }
    XCTAssertEqual(twice.reply, "refused")
  }

  func testOneSignUpAtATime() async throws {
    let reply = try await leave.approving {
      let again = try? await leave.approving { "" }
      return again == nil ? "refused" : "ran"
    }
    XCTAssertEqual(reply.reply, "refused")
  }

  private let signUpPasskey = Data(repeating: 3, count: 16)

  /// The sign-up's passkey, created at 0 s, before its backup's request starts.
  private func createSignUpPasskey() throws {
    let approval = try leave.create(inFront: true)
    leave.made(signUpPasskey, onSecurityKey: false, for: approval)
  }

  /// The backup's request runs inside the sign-up's: the page reads the backup's passkey, and the
  /// sign-up keeps the passkey it created.
  func testBackupInsideTheSignUp() async throws {
    let reply = try await leave.approving {
      try createSignUpPasskey()
      let backup = try await leave.approving(backup: true) {
        let approval = try leave.create(inFront: true)
        XCTAssertTrue(approval.backup)
        leave.made(passkey, onSecurityKey: true, for: approval)
        return await read()
      }
      XCTAssertEqual(backup.created, passkey)
      return backup.reply
    }
    XCTAssertEqual(reply.reply, "read on a security key")
    XCTAssertEqual(reply.created, signUpPasskey)
  }

  /// A backup's request reads only the passkey it created, never the sign-up's.
  func testBackupReadsNotTheSignUpsPasskey() async throws {
    let reply = try await leave.approving {
      try createSignUpPasskey()
      return try await leave.approving(backup: true) {
        let before = await read(signUpPasskey)
        try create()
        let after = await read(signUpPasskey)
        return "\(before); \(after)"
      }.reply
    }
    XCTAssertEqual(
      reply.reply,
      "refused at 0 s: \(noRead); refused at 30 s: the page named another passkey than the one just created"
    )
  }

  func testOneBackupAtATime() async throws {
    let reply = try await leave.approving(backup: true) {
      let again = try? await leave.approving(backup: true) { "" }
      return again == nil ? "refused" : "ran"
    }
    XCTAssertEqual(reply.reply, "refused")
  }

  /// The backup's request ends while its read waits for the app, and the sign-up's runs on.
  func testNoReadOnceTheBackupsRequestEndsWhileItWaits() async throws {
    var waiting: CheckedContinuation<Void, Never>?
    var reading: Task<String, Never>?
    let reply = try await leave.approving {
      let parked = try await leave.approving(backup: true) {
        try create()
        away = { _ in true }
        reading = Task { [unowned self] in
          do {
            _ = try await leave.read(
              passkey, inFront: { [unowned self] in !away(time) },
              wait: { await withCheckedContinuation { waiting = $0 } })
            return "read"
          } catch {
            return (error as? LocalizedError)?.errorDescription ?? "\(error)"
          }
        }
        // The read parks on its first wait, unless it ends at once.
        for _ in 0..<1000 where waiting == nil { await Task.yield() }
        return waiting == nil ? "never waited" : "waiting"
      }
      XCTAssertEqual(parked.reply, "waiting")
      away = { _ in false }
      waiting?.resume()
      return await reading!.value
    }.reply
    XCTAssertEqual(reply, noRead)
  }

  /// iOS's refusal for an unverified passkey domain marks only the request whose passkey it was.
  func testUnverifiedMarksItsOwnRequest() async throws {
    var earlier: PasskeyLeave.Approval?
    let refused = try await leave.approving {
      earlier = try leave.create(inFront: true)
      leave.unverified(earlier!)
      return ""
    }
    XCTAssertTrue(refused.unverified)
    XCTAssertNil(refused.created)
    let next = try await leave.approving {
      leave.unverified(earlier!)
      try create()
      return ""
    }
    XCTAssertFalse(next.unverified)
    XCTAssertEqual(next.created, passkey)
  }

  /// iOS's refusal at a backup's creation marks the backup's request, and the sign-up's runs on.
  func testUnverifiedBackupLeavesTheSignUp() async throws {
    let reply = try await leave.approving {
      try createSignUpPasskey()
      let backup = try await leave.approving(backup: true) {
        let approval = try leave.create(inFront: true)
        leave.unverified(approval)
        return ""
      }
      XCTAssertTrue(backup.unverified)
      return ""
    }
    XCTAssertFalse(reply.unverified)
    XCTAssertEqual(reply.created, signUpPasskey)
  }
}
