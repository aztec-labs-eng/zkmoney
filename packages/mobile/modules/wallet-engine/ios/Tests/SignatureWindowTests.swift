import XCTest

@testable import WalletEngine

/// The ten cases of the rule both apps share (internal-docs/mobile/README.md, "Signing a payment"), on
/// virtual time. The person confirms the payment at 0 s, so its window ends at 120 s. Each case
/// checks the reply and when a sheet came up.
@MainActor
final class SignatureWindowTests: XCTestCase {
  private var time: TimeInterval = 0
  /// Seconds each wait moves the clock. The app looks every quarter second; a longer step lets
  /// two things happen between looks.
  private var step: TimeInterval = 1
  private var away: (TimeInterval) -> Bool = { _ in false }
  private var at: [TimeInterval: () async -> Void] = [:]
  private var sheets: [TimeInterval] = []
  private lazy var payments = SignatureWindow(now: { [unowned self] in Date(timeIntervalSince1970: time) })

  private func sign(answer: String = "signature") async -> String {
    do {
      return try await payments.sign(
        inFront: { [unowned self] in !away(time) },
        wait: { [unowned self] in
          let until = time + step
          while time < until {
            time += 1
            await at[time]?()
          }
        },
        made: { $0 == "signature" }
      ) { [unowned self] in
        sheets.append(time)
        return answer
      }
    } catch {
      return "refused at \(Int(time)) s: \((error as? LocalizedError)?.errorDescription ?? "\(error)")"
    }
  }

  private let refused = "no confirmed payment is waiting for a signature"

  func testInFront() async throws {
    _ = try payments.confirm()
    time = 3
    let reply = await sign()
    XCTAssertEqual(reply, "signature")
    XCTAssertEqual(sheets, [3])
  }

  func testBehindAnAlert() async throws {
    _ = try payments.confirm()
    away = { $0 < 8 }
    time = 3
    let reply = await sign()
    XCTAssertEqual(reply, "signature")
    XCTAssertEqual(sheets, [8])
  }

  func testNotificationShade() async throws {
    _ = try payments.confirm()
    away = { 2 <= $0 && $0 < 4 }
    time = 3
    let reply = await sign()
    XCTAssertEqual(reply, "signature")
    XCTAssertEqual(sheets, [4])
  }

  func testWindowRunsOutWhileAway() async throws {
    _ = try payments.confirm()
    away = { $0 < 130 }
    time = 110
    let reply = await sign()
    XCTAssertEqual(reply, "refused at 120 s: \(refused)")
    XCTAssertEqual(sheets, [])
  }

  func testNoApproval() async throws {
    time = 3
    let none = await sign()
    XCTAssertEqual(none, "refused at 3 s: \(refused)")
    time = 0
    _ = try payments.confirm()
    time = 121
    let late = await sign()
    XCTAssertEqual(late, "refused at 121 s: \(refused)")
    XCTAssertEqual(sheets, [])
  }

  func testOneSignature() async throws {
    _ = try payments.confirm()
    away = { $0 < 8 }
    var second = ""
    at[5] = { [unowned self] in second = await sign() }
    time = 3
    let first = await sign()
    XCTAssertEqual(second, "refused at 5 s: \(refused)")
    XCTAssertEqual(first, "signature")
    XCTAssertEqual(sheets, [8])
  }

  func testAnswerWithoutSignature() async throws {
    _ = try payments.confirm()
    time = 3
    let unavailable = await sign(answer: "unavailable")
    time = 4
    let passkey = await sign()
    time = 5
    let third = await sign()
    XCTAssertEqual(unavailable, "unavailable")
    XCTAssertEqual(passkey, "signature")
    XCTAssertEqual(third, "refused at 5 s: \(refused)")
    XCTAssertEqual(sheets, [3, 4])
  }

  func testAnswerWithoutSignatureAfterItsRequestEnded() async throws {
    let first = try payments.confirm()
    time = 3
    var second = ""
    let unavailable = try await payments.sign(inFront: { true }, wait: {}, made: { $0 == "signature" }) {
      [unowned self] in
      payments.end(first)
      _ = try payments.confirm()
      second = await sign()
      return "unavailable"
    }
    let third = await sign()
    XCTAssertEqual(unavailable, "unavailable")
    XCTAssertEqual(second, "signature")
    XCTAssertEqual(third, "refused at 3 s: \(refused)")
  }

  func testRequestEndsWhileWaiting() async throws {
    let payment = try payments.confirm()
    away = { $0 < 8 }
    at[6] = { [unowned self] in payments.end(payment) }
    time = 3
    let reply = await sign()
    XCTAssertEqual(reply, "refused at 6 s: \(refused)")
    XCTAssertEqual(sheets, [])
  }

  func testLaterPaymentsApproval() async throws {
    let first = try payments.confirm()
    away = { $0 < 8 }
    step = 5
    at[6] = { [unowned self] in payments.end(first) }
    at[7] = { [unowned self] in _ = try? payments.confirm() }
    time = 3
    let earlier = await sign()
    XCTAssertEqual(earlier, "refused at 8 s: \(refused)")
    let later = await sign()
    XCTAssertEqual(later, "signature")
    XCTAssertEqual(sheets, [8])
  }
}
