#if canImport(CryptoKit) && canImport(Security)
import CryptoKit
import Security
import XCTest

@testable import WalletEngine

/// How the transfer-check bundle rests on the phone. The Keychain calls themselves need an app.
final class TransferCheckSealTests: XCTestCase {
  private let bundle = #"{"addressSecret":"0x0a","senders":[{"tag":"adá"}]}"#

  func testASealedBundleOpensWithItsKeyAlone() throws {
    let key = SymmetricKey(size: .bits256)
    let sealed = try TransferCheckSeal.seal(bundle, with: key)
    XCTAssertNil(sealed.range(of: Data("addressSecret".utf8)))
    XCTAssertEqual(try TransferCheckSeal.open(sealed, with: key), bundle)
    XCTAssertThrowsError(try TransferCheckSeal.open(sealed, with: SymmetricKey(size: .bits256)))
  }

  func testAChangedOrUnsealedBundleDoesNotOpen() throws {
    let key = SymmetricKey(size: .bits256)
    var sealed = try TransferCheckSeal.seal(bundle, with: key)
    sealed[sealed.count / 2] ^= 1
    XCTAssertThrowsError(try TransferCheckSeal.open(sealed, with: key))
    XCTAssertThrowsError(try TransferCheckSeal.open(Data(bundle.utf8), with: key))
    XCTAssertThrowsError(try TransferCheckSeal.open(Data(), with: key))
  }

  func testTheKeyOpensOnALockedPhoneAndNeverLeavesIt() {
    let attributes = TransferCheckSeal.attributes(SymmetricKey(size: .bits256))
    XCTAssertEqual(
      attributes[kSecAttrAccessible as String] as? String,
      kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
    XCTAssertEqual(attributes[kSecAttrSynchronizable as String] as? Bool, false)
    XCTAssertEqual((attributes[kSecValueData as String] as? Data)?.count, 32)
  }
}
#endif
