import XCTest

@testable import WalletEngine

/// The look the app's Settings picked, as the phone keeps it (internal-docs/mobile/README.md, "Settings").
/// The rules are the same on Android (`AppearanceChoiceTest.kt`).
final class AppearanceChoiceTests: XCTestCase {
  func testALaunchTakesTheThemeTheChoiceForces() {
    XCTAssertEqual(AppearanceChoice.theme(of: #"{"theme":"light","background":"film"}"#), .light)
    XCTAssertEqual(AppearanceChoice.theme(of: #"{"theme":"dark","background":"flat"}"#), .dark)
  }

  func testALaunchFollowsThePhoneOtherwise() {
    for json in [
      nil, "", "not json", "[]", "{}", #"{"theme":"system"}"#, #"{"theme":"sepia"}"#,
      #"{"theme":1}"#,
    ] {
      XCTAssertNil(AppearanceChoice.theme(of: json), json ?? "nil")
    }
  }

  func testThePhoneKeepsTheChoiceTheAppWrote() throws {
    let suite = "AppearanceChoiceTests"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    XCTAssertNil(AppearanceChoice.read(from: defaults))
    let json = #"{"theme":"dark","background":"fine"}"#
    XCTAssertTrue(AppearanceChoice.write(json, to: defaults))
    XCTAssertEqual(AppearanceChoice.read(from: defaults), json)
    XCTAssertFalse(AppearanceChoice.write("not json", to: defaults))
    XCTAssertFalse(AppearanceChoice.write("[]", to: defaults))
    XCTAssertEqual(AppearanceChoice.read(from: defaults), json)
  }
}
