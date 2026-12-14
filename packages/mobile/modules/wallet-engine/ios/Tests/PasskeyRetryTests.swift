import XCTest

@testable import WalletEngine

/// The second ask, on virtual time. Each attempt takes the seconds the test gives it, then answers
/// or fails.
@MainActor
final class PasskeyRetryTests: XCTestCase {
  private struct Failed: Error {}
  private struct Other: Error {}

  private var time: TimeInterval = 0
  private var waits: [TimeInterval] = []
  private var attempts = 0
  private lazy var retry = PasskeyRetry(
    now: { [unowned self] in Date(timeIntervalSince1970: time) },
    wait: { [unowned self] in
      waits.append($0)
      time += $0
    })

  /// Runs the ask where attempt `n` takes `steps[n].seconds`, then gives `steps[n].answer`:
  /// its text, or the error it throws.
  private func ask(_ steps: [(seconds: TimeInterval, answer: Result<String, Error>)]) async -> String
  {
    do {
      return try await retry.ask(
        { [unowned self] in
          let step = steps[attempts]
          attempts += 1
          time += step.seconds
          return try step.answer.get()
        }, failed: { $0 is Failed })
    } catch is PasskeyRetry.Unverified {
      return "unverified"
    } catch {
      return "\(type(of: error))"
    }
  }

  func testAnAnswerComesBackAtOnce() async {
    let answer = await ask([(4, .success("passkey"))])
    XCTAssertEqual(answer, "passkey")
    XCTAssertEqual(attempts, 1)
    XCTAssertEqual(waits, [])
  }

  func testAFailureBeforeAnySheetAsksOnceMoreAfterThePause() async {
    let answer = await ask([(0.3, .failure(Failed())), (5, .success("passkey"))])
    XCTAssertEqual(answer, "passkey")
    XCTAssertEqual(attempts, 2)
    XCTAssertEqual(waits, [PasskeyRetry.pause])
  }

  func testTwoFailuresBeforeAnySheetAreUnverified() async {
    let answer = await ask([(0.3, .failure(Failed())), (0.2, .failure(Failed()))])
    XCTAssertEqual(answer, "unverified")
    XCTAssertEqual(attempts, 2)
  }

  func testAFailureOnceASheetCouldHaveShownIsThrownAsItIs() async {
    let answer = await ask([(PasskeyRetry.unshownWithin, .failure(Failed()))])
    XCTAssertEqual(answer, "Failed")
    XCTAssertEqual(attempts, 1)
    XCTAssertEqual(waits, [])
  }

  func testAnotherErrorIsThrownAsItIsWithoutAsking() async {
    let answer = await ask([(0.1, .failure(Other()))])
    XCTAssertEqual(answer, "Other")
    XCTAssertEqual(attempts, 1)
  }

  func testTheSecondAsksOwnLateFailureIsThrownAsItIs() async {
    let answer = await ask([(0.3, .failure(Failed())), (8, .failure(Failed()))])
    XCTAssertEqual(answer, "Failed")
    XCTAssertEqual(attempts, 2)
  }
}
