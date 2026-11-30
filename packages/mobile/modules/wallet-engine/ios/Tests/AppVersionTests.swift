import XCTest

@testable import WalletEngine

/// The app's version and build number, which Settings shows and the page's error reports carry.
/// The same on Android (`AppVersionTest.kt`).
final class AppVersionTests: XCTestCase {
  private let info: [String: Any] = [
    "CFBundleShortVersionString": "1.2.0", "CFBundleVersion": "202611270950",
  ]

  func testTheModuleGivesTheBundlesVersionAndBuild() {
    XCTAssertEqual(AppVersion(info: info).fields, ["version": "1.2.0", "build": "202611270950"])
  }

  func testABundleWithoutThemGivesEmptyText() {
    XCTAssertEqual(AppVersion(info: [:]).fields, ["version": "", "build": ""])
  }

  func testThePageHearsThemAsJSONWithThePlatform() throws {
    let json = try AppVersion(info: info).json()
    let fields = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: String])
    XCTAssertEqual(fields, ["platform": "ios", "version": "1.2.0", "build": "202611270950"])
  }
}
