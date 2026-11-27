import XCTest

@testable import WalletEngine

#if canImport(Security)
import Security
#endif

/// A phone's Keychain as the kept account sees it: iOS deletes the item with the passcode, refuses
/// one while there is none, and gives nothing while the phone is locked. The rules are the same on
/// Android (`KeptAccountTest.kt`).
private final class Phone: KeptAccountVault {
  var passcode = true {
    didSet { if !passcode { saved = nil } }
  }
  var locked = false
  var saved: Data?

  func read() throws -> KeptAccountFound {
    if locked { return .locked }
    return saved.map { .record($0) } ?? .none
  }

  func write(_ data: Data) throws {
    saved = nil
    guard passcode else { throw NSError(domain: "Phone", code: 1) }
    saved = data
  }

  func delete() throws { saved = nil }
}

final class KeptAccountTests: XCTestCase {
  private let record = #"{"version":1,"msk":"0x0a","tag":"ada","credentialId":"a1"}"#
  private let suite = "KeptAccountTests"
  private var defaults: UserDefaults!

  override func setUp() {
    defaults = UserDefaults(suiteName: suite)
    defaults.removePersistentDomain(forName: suite)
  }

  override func tearDown() {
    defaults.removePersistentDomain(forName: suite)
  }

  func testItKeepsTheAccountUntilForgotten() async throws {
    let kept = KeptAccount(vault: Phone(), defaults: defaults)
    XCTAssertFalse(kept.keeps())
    try kept.keep(record)
    XCTAssertTrue(kept.keeps())
    let read = try await kept.read()
    XCTAssertEqual(read, record)
    try kept.forget()
    XCTAssertFalse(kept.keeps())
    let after = try await kept.read()
    XCTAssertNil(after)
  }

  func testAKeepReplacesTheAccountKeptBefore() async throws {
    let kept = KeptAccount(vault: Phone(), defaults: defaults)
    try kept.keep(record)
    try kept.keep(#"{"credentialId":"b2"}"#)
    let read = try await kept.read()
    XCTAssertEqual(read, #"{"credentialId":"b2"}"#)
  }

  func testAPhoneWithNoPasscodeKeepsNone() async throws {
    let phone = Phone()
    phone.passcode = false
    let kept = KeptAccount(vault: phone, defaults: defaults)
    XCTAssertThrowsError(try kept.keep(record))
    XCTAssertFalse(kept.keeps())
    let read = try await kept.read()
    XCTAssertNil(read)
  }

  func testRemovingThePasscodeForgetsTheAccount() async throws {
    let phone = Phone()
    let kept = KeptAccount(vault: phone, defaults: defaults)
    try kept.keep(record)
    phone.passcode = false
    // The flag outlives the item, so the launch tries, finds nothing, and asks for the passkey.
    XCTAssertTrue(kept.keeps())
    let read = try await kept.read()
    XCTAssertNil(read)
    XCTAssertFalse(kept.keeps())
  }

  func testAReinstallFindsNoAccountAndDeletesTheOldItem() async throws {
    let phone = Phone()
    try KeptAccount(vault: phone, defaults: defaults).keep(record)
    // The Keychain outlives the app's deletion; its UserDefaults do not.
    let reinstalled = "KeptAccountTests.reinstalled"
    let fresh = try XCTUnwrap(UserDefaults(suiteName: reinstalled))
    fresh.removePersistentDomain(forName: reinstalled)
    defer { fresh.removePersistentDomain(forName: reinstalled) }
    let kept = KeptAccount(vault: phone, defaults: fresh)
    XCTAssertFalse(kept.keeps())
    XCTAssertNil(phone.saved)
    let read = try await kept.read()
    XCTAssertNil(read)
  }

  func testAReadWaitsForTheUnlock() async throws {
    let phone = Phone()
    let kept = KeptAccount(vault: phone, defaults: defaults)
    try kept.keep(record)
    phone.locked = true
    let read = Task { try await kept.read() }
    try await Task.sleep(for: .milliseconds(300))
    phone.locked = false
    let value = try await read.value
    XCTAssertEqual(value, record)
  }

  func testForgettingFirstDropsTheFlag() throws {
    final class Stuck: KeptAccountVault {
      var saved: Data? = Data("kept".utf8)
      func read() throws -> KeptAccountFound { saved.map { .record($0) } ?? .none }
      func write(_ data: Data) throws { saved = data }
      func delete() throws { throw NSError(domain: "Stuck", code: 1) }
    }
    let kept = KeptAccount(vault: Stuck(), defaults: defaults)
    try kept.keep(record)
    XCTAssertThrowsError(try kept.forget())
    // A record whose delete failed is never read again.
    XCTAssertFalse(kept.keeps())
  }

  func testTheRecordNamesThePasskeyThatSigns() {
    XCTAssertEqual(KeptAccount.credential(in: record), "a1")
    XCTAssertNil(KeptAccount.credential(in: #"{"credentialId":""}"#))
    XCTAssertNil(KeptAccount.credential(in: "not json"))
  }

  #if canImport(Security)
  func testTheKeychainItemStaysOnThisPhoneWhileItHasAPasscode() {
    let attributes = KeychainVault.attributes(Data())
    XCTAssertEqual(
      attributes[kSecAttrAccessible as String] as? String,
      kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly as String)
    XCTAssertEqual(attributes[kSecAttrSynchronizable as String] as? Bool, false)
    XCTAssertEqual(attributes[kSecAttrService as String] as? String, "money.zk.wallet.kept-account")
  }
  #endif
}
