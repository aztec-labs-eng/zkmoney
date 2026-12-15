import XCTest

@testable import WalletEngine

/// When the launch screen gives way (internal-docs/mobile/README.md, "Launch screen"). The same on Android
/// (`LaunchHoldTest.kt`).
final class LaunchHoldTests: XCTestCase {
  /// The timeouts scheduled, with their delays, run by the test.
  private var timeouts: [(TimeInterval, () -> Void)] = []
  private lazy var launches = LaunchHold { [unowned self] delay, run in timeouts.append((delay, run)) }

  func testALaunchHoldsUntilTheFirstFrame() {
    var ended = 0
    launches.hold { ended += 1 }
    XCTAssertEqual(ended, 0)
    launches.release()
    launches.release()
    XCTAssertEqual(ended, 1)
  }

  func testALaunchWithNoFirstFrameEndsAfterItsTimeout() {
    var ended = 0
    launches.hold { ended += 1 }
    XCTAssertEqual(timeouts.map(\.0), [LaunchHold.safety])
    timeouts[0].1()
    XCTAssertEqual(ended, 1)
  }

  func testAnEarlierStartsTimeoutLeavesALaterHold() {
    var first = 0
    var second = 0
    launches.hold { first += 1 }
    launches.release()
    launches.hold { second += 1 }
    timeouts[0].1()
    XCTAssertEqual(second, 0)
    timeouts[1].1()
    XCTAssertEqual([first, second], [1, 1])
  }

  func testANewRootViewTakesTheLastLaunchScreenDown() {
    var first = 0
    launches.hold { first += 1 }
    launches.hold {}
    XCTAssertEqual(first, 1)
  }
}
