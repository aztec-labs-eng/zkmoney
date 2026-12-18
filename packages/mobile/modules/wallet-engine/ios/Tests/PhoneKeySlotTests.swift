import XCTest

@testable import WalletEngine

/// Each account's phone key in a slot of its own, as `PhoneKey` names its Keychain items. The same
/// on Android (`PhoneKeySlotTest.kt`).
final class PhoneKeySlotTests: XCTestCase {
  private let first = "0123456789abcdef0123456789abcdef"
  private let second = "fedcba9876543210fedcba9876543210"

  func testTwoSlotsNameDifferentItems() throws {
    let a = try XCTUnwrap(PhoneKeySlot(first))
    let b = try XCTUnwrap(PhoneKeySlot(second))
    XCTAssertEqual(a.keyTag, "money.zk.wallet.phone-key.\(first)")
    XCTAssertEqual(a.secret, "secret.\(first)")
    XCTAssertEqual(a.marker, "marker.\(first)")
    XCTAssertNotEqual(a.keyTag, b.keyTag)
    XCTAssertNotEqual(a.secret, b.secret)
    XCTAssertNotEqual(a.marker, b.marker)
  }

  func testTheEmptySlotIsTheKeyFromBeforeSlots() throws {
    let slotless = try XCTUnwrap(PhoneKeySlot(""))
    XCTAssertEqual(slotless.keyTag, "money.zk.wallet.phone-key")
    XCTAssertEqual(slotless.secret, "secret")
    XCTAssertEqual(slotless.marker, "marker")
  }

  func testRefusesAnyOtherName() {
    for name in [
      "0123456789ABCDEF0123456789ABCDEF", "0123456789abcdef", first + "0", "../marker",
      "0123456789abcdef0123456789abcdeg", "０123456789abcdef0123456789abcde",
    ] {
      XCTAssertNil(PhoneKeySlot(name), name)
    }
  }
}
