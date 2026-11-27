import XCTest

@testable import WalletEngine

#if canImport(Security)
import Security
#endif

/// A phone's Keychain and Face ID as the kept account sees them: iOS makes the item unreadable when
/// a face or finger changes, and the check answers as the person did. The rules are the same on
/// Android (`KeptAccountTest.kt`).
private final class Phone: KeptAccountVault {
  /// Face ID or Touch ID is set up, and the app may use it.
  var biometry = true
  /// How the person answers the check.
  var answer: KeptAccountFound?
  /// iOS dropped the item: its faces or fingers changed.
  var dropped = false
  var saved: Data?
  private(set) var checks = 0

  func ready() -> Bool { biometry }

  func read() async throws -> KeptAccountFound {
    guard let saved, !dropped else { return .none }
    checks += 1
    return answer ?? .record(saved)
  }

  func write(_ data: Data) throws {
    saved = data
    dropped = false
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
    let opened = try await kept.open()
    XCTAssertEqual(opened, .record(record))
    try kept.forget()
    XCTAssertFalse(kept.keeps())
    let after = try await kept.open()
    XCTAssertEqual(after, .none)
  }

  func testAKeepReplacesTheAccountKeptBefore() async throws {
    let kept = KeptAccount(vault: Phone(), defaults: defaults)
    try kept.keep(record)
    try kept.keep(#"{"credentialId":"b2"}"#)
    let opened = try await kept.open()
    XCTAssertEqual(opened, .record(#"{"credentialId":"b2"}"#))
  }

  func testNoCheckRunsWhenNothingIsKept() async throws {
    let phone = Phone()
    let opened = try await KeptAccount(vault: phone, defaults: defaults).open()
    XCTAssertEqual(opened, .none)
    XCTAssertEqual(phone.checks, 0)
  }

  func testAClosedCheckKeepsTheAccountForTheNextTry() async throws {
    let phone = Phone()
    let kept = KeptAccount(vault: phone, defaults: defaults)
    try kept.keep(record)
    phone.answer = .cancelled
    let closed = try await kept.open()
    XCTAssertEqual(closed, .cancelled)
    XCTAssertTrue(kept.keeps())
    phone.answer = nil
    let opened = try await kept.open()
    XCTAssertEqual(opened, .record(record))
  }

  func testChoosingThePasskeyKeepsTheAccount() async throws {
    let phone = Phone()
    let kept = KeptAccount(vault: phone, defaults: defaults)
    try kept.keep(record)
    phone.answer = .fallback
    let opened = try await kept.open()
    XCTAssertEqual(opened, .fallback)
    XCTAssertTrue(kept.keeps())
  }

  func testAPhoneThatCannotCheckNowForgetsTheAccount() async throws {
    let phone = Phone()
    let kept = KeptAccount(vault: phone, defaults: defaults)
    try kept.keep(record)
    phone.answer = .unavailable
    let opened = try await kept.open()
    XCTAssertEqual(opened, .none)
    XCTAssertNil(phone.saved)
    XCTAssertFalse(kept.keeps())
  }

  func testANewFaceForgetsTheAccount() async throws {
    let phone = Phone()
    let kept = KeptAccount(vault: phone, defaults: defaults)
    try kept.keep(record)
    // The flag outlives the item, so the launch learns the passkey is needed once.
    phone.dropped = true
    XCTAssertTrue(kept.keeps())
    let opened = try await kept.open()
    XCTAssertEqual(opened, .invalidated)
    XCTAssertEqual(phone.checks, 0)
    XCTAssertFalse(kept.keeps())
  }

  func testAnItemThatFailsAfterThePassedCheckIsForgotten() async throws {
    let phone = Phone()
    let kept = KeptAccount(vault: phone, defaults: defaults)
    try kept.keep(record)
    phone.answer = .invalidated
    let opened = try await kept.open()
    XCTAssertEqual(opened, .invalidated)
    XCTAssertNil(phone.saved)
  }

  func testAPhoneWithNoFaceIDKeepsNone() async throws {
    let phone = Phone()
    let kept = KeptAccount(vault: phone, defaults: defaults)
    try kept.keep(record)
    phone.biometry = false
    XCTAssertThrowsError(try kept.keep(record))
    XCTAssertNil(phone.saved)
    XCTAssertFalse(kept.keeps())
  }

  func testTurningFaceIDOffForgetsTheAccount() async throws {
    let phone = Phone()
    let kept = KeptAccount(vault: phone, defaults: defaults)
    try kept.keep(record)
    phone.biometry = false
    XCTAssertFalse(kept.keeps())
    XCTAssertNil(phone.saved)
    phone.biometry = true
    let opened = try await kept.open()
    XCTAssertEqual(opened, .none)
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
    let opened = try await kept.open()
    XCTAssertEqual(opened, .none)
    XCTAssertEqual(phone.checks, 0)
  }

  func testForgettingFirstDropsTheFlag() throws {
    final class Stuck: KeptAccountVault {
      var saved: Data? = Data("kept".utf8)
      func ready() -> Bool { true }
      func read() async throws -> KeptAccountFound { saved.map { .record($0) } ?? .none }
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

  #if canImport(Security) && canImport(LocalAuthentication)
  func testTheKeychainItemOpensForTheFacesSetUpWhenKeptAlone() throws {
    let attributes = try KeychainVault.attributes(Data())
    XCTAssertNotNil(attributes[kSecAttrAccessControl as String])
    XCTAssertNil(attributes[kSecAttrAccessible as String])
    XCTAssertEqual(attributes[kSecAttrSynchronizable as String] as? Bool, false)
    XCTAssertEqual(attributes[kSecAttrService as String] as? String, "money.zk.wallet.kept-account")
    XCTAssertEqual(attributes[kSecAttrAccount as String] as? String, "v2")
  }
  #endif
}
