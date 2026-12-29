import XCTest

@testable import WalletEngine

/// The passkeys the phone has seen on a security key, which a payment asks the key for.
final class SecurityKeyPasskeysTests: XCTestCase {
  func testOnlyAPasskeySeenOnAKeyIsOnOne() throws {
    let suite = "SecurityKeyPasskeysTests"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defaults.removePersistentDomain(forName: suite)
    defer { defaults.removePersistentDomain(forName: suite) }
    let onKey = Data(repeating: 1, count: 16)
    let other = Data(repeating: 2, count: 16)
    XCTAssertFalse(SecurityKeyPasskeys.holds(onKey, in: defaults))
    SecurityKeyPasskeys.remember(onKey, in: defaults)
    SecurityKeyPasskeys.remember(onKey, in: defaults)
    XCTAssertTrue(SecurityKeyPasskeys.holds(onKey, in: defaults))
    XCTAssertFalse(SecurityKeyPasskeys.holds(other, in: defaults))
    XCTAssertEqual(SecurityKeyPasskeys.all(in: defaults), [onKey])
    XCTAssertEqual(defaults.array(forKey: "money.zk.wallet.security-key-passkeys")?.count, 1)
  }
}
