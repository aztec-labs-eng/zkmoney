import XCTest

@testable import WalletEngine

/// The second ask, on virtual time. Each attempt takes the seconds the test gives it, then answers
/// or fails.
@MainActor
final class PasskeyRetryTests: XCTestCase {
  private struct Unverified: Error {}
  private struct Other: Error {}

  private var time: TimeInterval = 0
  private var waits: [TimeInterval] = []
  private var attempts = 0
  private var inFront = true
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
        }, unverified: { $0 is Unverified }, inFront: { [unowned self] in inFront })
    } catch let unverified as PasskeyRetry.Unverified {
      return "unverified after \(type(of: unverified.cause))"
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

  func testAnUnverifiedFailureBeforeAnySheetAsksOnceMoreAfterThePause() async {
    let answer = await ask([(0.3, .failure(Unverified())), (5, .success("passkey"))])
    XCTAssertEqual(answer, "passkey")
    XCTAssertEqual(attempts, 2)
    XCTAssertEqual(waits, [PasskeyRetry.pause])
  }

  func testTwoUnverifiedFailuresBeforeAnySheetThrowUnverifiedWithTheSecond() async {
    let answer = await ask([(0.3, .failure(Unverified())), (0.2, .failure(Unverified()))])
    XCTAssertEqual(answer, "unverified after Unverified")
    XCTAssertEqual(attempts, 2)
    XCTAssertEqual(waits, [PasskeyRetry.pause])
  }

  func testAnAppThatLeftTheFrontDuringThePauseIsNotAskedAgain() async {
    inFront = false
    let answer = await ask([(0.3, .failure(Unverified()))])
    XCTAssertEqual(answer, "Unverified")
    XCTAssertEqual(attempts, 1)
    XCTAssertEqual(waits, [PasskeyRetry.pause])
  }

  func testAFailureOnceASheetCouldHaveShownIsThrownAsItIs() async {
    let answer = await ask([(PasskeyRetry.unshownWithin, .failure(Unverified()))])
    XCTAssertEqual(answer, "Unverified")
    XCTAssertEqual(attempts, 1)
    XCTAssertEqual(waits, [])
  }

  func testAnotherQuickErrorIsThrownAsItIsWithoutAsking() async {
    let answer = await ask([(0.1, .failure(Other()))])
    XCTAssertEqual(answer, "Other")
    XCTAssertEqual(attempts, 1)
    XCTAssertEqual(waits, [])
  }

  func testTheSecondAsksOwnLateFailureIsThrownAsItIs() async {
    let answer = await ask([(0.3, .failure(Unverified())), (8, .failure(Unverified()))])
    XCTAssertEqual(answer, "Unverified")
    XCTAssertEqual(attempts, 2)
  }
}
