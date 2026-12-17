import XCTest

@testable import WalletEngine

/// The accounts the phone remembers across sign-ins and sign-outs (internal-docs/mobile/README.md,
/// "Signing in"). The rules are the same on Android (`RememberedAccountTest.kt`).
final class RememberedAccountTests: XCTestCase {
  private let ada = RememberedAccount(tag: "ada", credentialId: "a1")
  private let bob = RememberedAccount(tag: "bob", credentialId: "b2")
  private let opensBob = #"{"ok":true,"value":{"address":"0x1","tag":"bob"}}"#
  private let slot = "0123456789abcdef0123456789abcdef"
  private var opensBobWithKey: String {
    #"{"ok":true,"value":{"address":"0x1","tag":"bob","phoneKeySlot":"\#(slot)"}}"#
  }
  private var bobWithKey: RememberedAccount {
    RememberedAccount(tag: "bob", credentialId: "b2", phoneKeySlot: slot)
  }

  func testASignInPutsItsAccountFirst() {
    XCTAssertEqual(RememberedAccount.after(reply: opensBob, credentialId: "b2", remembered: []), [bob])
    XCTAssertEqual(
      RememberedAccount.after(reply: opensBob, credentialId: "b2", remembered: [ada]), [bob, ada])
    XCTAssertEqual(
      RememberedAccount.after(reply: opensBob, credentialId: "b2", remembered: [ada, bob]), [bob, ada])
  }

  func testAnotherPasskeyOfTheSameAccountTakesItsPlace() {
    let older = RememberedAccount(tag: "bob", credentialId: "b1")
    XCTAssertEqual(
      RememberedAccount.after(reply: opensBob, credentialId: "b2", remembered: [ada, older]),
      [bob, ada])
  }

  func testASignUpsAccountRegistersUntilTheAppSaysItHas() {
    let signedUp = RememberedAccount.after(
      reply: opensBob, credentialId: "b2", signingUp: true, remembered: [ada])
    let registering = RememberedAccount(tag: "bob", credentialId: "b2", registering: true)
    XCTAssertEqual(signedUp, [registering, ada])
    // Opening it again, as Face ID does, keeps it registering.
    XCTAssertEqual(
      RememberedAccount.after(reply: opensBob, credentialId: "b2", remembered: signedUp),
      [registering, ada])
    XCTAssertEqual(RememberedAccount.registered("bob", in: signedUp), [bob, ada])
    XCTAssertEqual(RememberedAccount.registered("cat", in: signedUp), signedUp)
  }

  func testARefusedSignInLeavesTheAccountsRemembered() {
    let refused = #"{"ok":false,"failure":{"code":"account.unlockFailed"}}"#
    XCTAssertEqual(RememberedAccount.after(reply: refused, credentialId: "b2", remembered: [ada]), [ada])
    XCTAssertEqual(RememberedAccount.after(reply: "not json", credentialId: "b2", remembered: [ada]), [ada])
    XCTAssertEqual(RememberedAccount.after(reply: refused, credentialId: "b2", remembered: []), [])
  }

  func testAnAccountWithNoTagLeavesNoneRemembered() {
    for reply in [
      #"{"ok":true,"value":{"address":"0x1"}}"#,
      #"{"ok":true,"value":{"address":"0x1","tag":""}}"#,
    ] {
      XCTAssertEqual(
        RememberedAccount.after(reply: reply, credentialId: "b2", remembered: [ada]), [], reply)
    }
  }

  func testTheReplyNamesTheSlotOfTheAccountsPhoneKey() {
    XCTAssertEqual(
      RememberedAccount.after(reply: opensBobWithKey, credentialId: "b2", remembered: [ada]),
      [bobWithKey, ada])
    // The key a phone made before accounts had slots.
    let slotless = #"{"ok":true,"value":{"address":"0x1","tag":"bob","phoneKeySlot":""}}"#
    XCTAssertEqual(
      RememberedAccount.after(reply: slotless, credentialId: "b2", remembered: []),
      [RememberedAccount(tag: "bob", credentialId: "b2", phoneKeySlot: "")])
    // A reply that names none drops the one remembered.
    for reply in [
      opensBob,
      #"{"ok":true,"value":{"address":"0x1","tag":"bob","phoneKeySlot":null}}"#,
      #"{"ok":true,"value":{"address":"0x1","tag":"bob","phoneKeySlot":1}}"#,
    ] {
      XCTAssertEqual(
        RememberedAccount.after(reply: reply, credentialId: "b2", remembered: [bobWithKey]), [bob],
        reply)
    }
  }

  func testRegisteringKeepsThePhoneKeysSlot() {
    let signedUp = RememberedAccount.after(
      reply: opensBobWithKey, credentialId: "b2", signingUp: true, remembered: [ada])
    let registering = RememberedAccount(
      tag: "bob", credentialId: "b2", registering: true, phoneKeySlot: slot)
    XCTAssertEqual(signedUp, [registering, ada])
    XCTAssertEqual(RememberedAccount.registered("bob", in: signedUp), [bobWithKey, ada])
  }

  func testThePhoneKeySignsInToTheRegisteredAccountsWhoseKeyIsReady() throws {
    let ready = try XCTUnwrap(PhoneKeySlot(slot))
    let slotless = RememberedAccount(tag: "dan", credentialId: "d4", phoneKeySlot: "")
    let remembered = [
      RememberedAccount(
        tag: "eve", credentialId: "e5", phoneKeySlot: "f123456789abcdef0123456789abcdef"),
      bobWithKey,
      ada,
      RememberedAccount(tag: "cat", credentialId: "c3", registering: true, phoneKeySlot: slot),
      RememberedAccount(tag: "fay", credentialId: "f6", phoneKeySlot: "not a slot"),
      slotless,
    ]
    XCTAssertEqual(
      RememberedAccount.phoneKeySignIns(remembered) { $0 == ready || $0.name.isEmpty },
      ["b2", "d4"])
    XCTAssertEqual(RememberedAccount.phoneKeySignIns(remembered) { _ in false }, [])
    XCTAssertEqual(RememberedAccount.phoneKeySignIns([]) { _ in true }, [])
  }

  func testASignInWithThePhoneKeyFindsTheAccountThatListsIt() {
    let slotless = RememberedAccount(tag: "dan", credentialId: "d4", phoneKeySlot: "")
    let fay = RememberedAccount(tag: "fay", credentialId: "f6", phoneKeySlot: "not a slot")
    let remembered = [ada, bobWithKey, slotless, fay]
    let bobs = RememberedAccount.withPhoneKey("b2", in: remembered)
    XCTAssertEqual(bobs?.account, bobWithKey)
    XCTAssertEqual(bobs?.slot.name, slot)
    XCTAssertEqual(RememberedAccount.withPhoneKey("d4", in: remembered)?.slot.name, "")
    for credentialId in ["a1", "f6", "z9"] {
      XCTAssertNil(RememberedAccount.withPhoneKey(credentialId, in: remembered), credentialId)
    }
  }

  func testRemovingAnAccountKeepsTheOthers() {
    XCTAssertEqual(RememberedAccount.removing("a1", from: [bob, ada]), [bob])
    XCTAssertEqual(RememberedAccount.removing("b2", from: [bob, ada]), [ada])
    XCTAssertEqual(RememberedAccount.removing("c3", from: [bob, ada]), [bob, ada])
  }

  func testThePhoneKeepsThemUntilRemoved() throws {
    let suite = "RememberedAccountTests"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    XCTAssertEqual(RememberedAccount.read(from: defaults), [])
    let registering = RememberedAccount(tag: "bob", credentialId: "b2", registering: true)
    RememberedAccount.write([registering, ada], to: defaults)
    XCTAssertEqual(RememberedAccount.read(from: defaults), [registering, ada])
    let json = try XCTUnwrap(RememberedAccount.json([registering, ada]))
    let fields = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(json.utf8)) as? [[String: Any]])
    XCTAssertEqual(fields.count, 2)
    XCTAssertEqual(fields[0]["tag"] as? String, "bob")
    XCTAssertEqual(fields[0]["registering"] as? Bool, true)
    XCTAssertEqual(fields[1] as? [String: String], ["tag": "ada", "credentialId": "a1"])
    RememberedAccount.write([], to: defaults)
    XCTAssertEqual(RememberedAccount.read(from: defaults), [])
    defaults.set("{}", forKey: "money.zk.wallet.remembered-accounts")
    XCTAssertEqual(RememberedAccount.read(from: defaults), [])
  }

  func testThePhoneKeepsThePhoneKeysSlot() throws {
    let suite = "RememberedAccountTests.phoneKey"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let slotless = RememberedAccount(tag: "dan", credentialId: "d4", phoneKeySlot: "")
    RememberedAccount.write([bobWithKey, slotless, ada], to: defaults)
    XCTAssertEqual(RememberedAccount.read(from: defaults), [bobWithKey, slotless, ada])
    let json = try XCTUnwrap(RememberedAccount.json([bobWithKey, slotless, ada]))
    let fields = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(json.utf8)) as? [[String: Any]])
    XCTAssertEqual(fields[0]["phoneKeySlot"] as? String, slot)
    XCTAssertEqual(fields[1]["phoneKeySlot"] as? String, "")
    XCTAssertNil(fields[2]["phoneKeySlot"])
    // A list an earlier build kept, before accounts named their phone key.
    defaults.set(
      #"[{"tag":"bob","credentialId":"b2","registering":true},{"tag":"ada","credentialId":"a1"}]"#,
      forKey: "money.zk.wallet.remembered-accounts")
    XCTAssertEqual(
      RememberedAccount.read(from: defaults),
      [RememberedAccount(tag: "bob", credentialId: "b2", registering: true), ada])
  }

  func testTheListStartsFromTheOneAccountAnEarlierBuildKept() throws {
    let suite = "RememberedAccountTests.legacy"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set(#"{"tag":"ada","credentialId":"a1"}"#, forKey: "money.zk.wallet.remembered-account")
    let kept = RememberedAccount(tag: "ada", credentialId: "a1", registering: true)
    XCTAssertEqual(RememberedAccount.read(from: defaults), [kept])
    RememberedAccount.write(RememberedAccount.registered("ada", in: [kept]), to: defaults)
    XCTAssertNil(defaults.string(forKey: "money.zk.wallet.remembered-account"))
    XCTAssertEqual(RememberedAccount.read(from: defaults), [ada])
    defaults.set("{}", forKey: "money.zk.wallet.remembered-account")
    defaults.removeObject(forKey: "money.zk.wallet.remembered-accounts")
    XCTAssertEqual(RememberedAccount.read(from: defaults), [])
  }
}
