import XCTest

@testable import WalletEngine

/// The accounts the phone remembers across sign-ins and sign-outs (internal-docs/mobile/README.md,
/// "Signing in"). The rules are the same on Android (`RememberedAccountTest.kt`).
final class RememberedAccountTests: XCTestCase {
  private let ada = RememberedAccount(tag: "ada", credentialId: "a1")
  private let bob = RememberedAccount(tag: "bob", credentialId: "b2")
  private let opensBob = #"{"ok":true,"value":{"address":"0x1","tag":"bob"}}"#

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

  func testASignInKeepsThePasskeysItsReplyNames() {
    let named =
      #"{"ok":true,"value":{"address":"0x1","tag":"bob","passkeys":"#
      + #"[{"credentialId":"b1"},{"credentialId":"b2","backup":true},{"credentialId":""},{}]}}"#
    let both = [
      RememberedPasskey(credentialId: "b1"), RememberedPasskey(credentialId: "b2", backup: true),
    ]
    let signedIn = RememberedAccount.after(reply: named, credentialId: "b2", remembered: [ada])
    XCTAssertEqual(signedIn, [RememberedAccount(tag: "bob", credentialId: "b2", passkeys: both), ada])
    // A reply that names none, as a sign-up's or a read that failed, keeps the ones the phone knew.
    let again = RememberedAccount.after(reply: opensBob, credentialId: "b1", remembered: signedIn)
    XCTAssertEqual(again, [RememberedAccount(tag: "bob", credentialId: "b1", passkeys: both), ada])
    XCTAssertEqual(
      RememberedAccount.registered("bob", in: [RememberedAccount(
        tag: "bob", credentialId: "b1", registering: true, passkeys: both)]),
      [RememberedAccount(tag: "bob", credentialId: "b1", passkeys: both)])
  }

  func testASignInKeepsWhereEachPasskeyLivesAndWhatThePhoneKnew() {
    let signedUp = [RememberedAccount(
      tag: "bob", credentialId: "b1",
      passkeys: [RememberedPasskey(credentialId: "b1", manager: "1Password")])]
    // A reply that says where a passkey lives replaces what the phone knew of it.
    let named =
      #"{"ok":true,"value":{"address":"0x1","tag":"bob","passkeys":"#
      + #"[{"credentialId":"b1","manager":"Apple Passwords"},"#
      + #"{"credentialId":"b2","backup":true,"securityKey":true}]}}"#
    XCTAssertEqual(
      RememberedAccount.after(reply: named, credentialId: "b2", remembered: signedUp).first?.passkeys,
      [
        RememberedPasskey(credentialId: "b1", manager: "Apple Passwords"),
        RememberedPasskey(credentialId: "b2", backup: true, securityKey: true),
      ])
    // One that names a passkey without saying where it lives keeps what the phone knew of it.
    let unnamed =
      #"{"ok":true,"value":{"address":"0x1","tag":"bob","passkeys":"#
      + #"[{"credentialId":"b1"},{"credentialId":"b2","backup":true,"manager":""}]}}"#
    XCTAssertEqual(
      RememberedAccount.after(reply: unnamed, credentialId: "b2", remembered: signedUp).first?.passkeys,
      [
        RememberedPasskey(credentialId: "b1", manager: "1Password"),
        RememberedPasskey(credentialId: "b2", backup: true),
      ])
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
    let withBackup = RememberedAccount(
      tag: "cat", credentialId: "c1",
      passkeys: [
        RememberedPasskey(credentialId: "c1"),
        RememberedPasskey(credentialId: "c2", backup: true, manager: "1Password", securityKey: true),
      ])
    RememberedAccount.write([withBackup], to: defaults)
    XCTAssertEqual(RememberedAccount.read(from: defaults), [withBackup])
    let listed = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(XCTUnwrap(RememberedAccount.json([withBackup])).utf8))
        as? [[String: Any]])
    XCTAssertEqual(listed[0]["passkeys"] as? [NSDictionary], [
      ["credentialId": "c1"],
      ["credentialId": "c2", "backup": true, "manager": "1Password", "securityKey": true],
    ])
    RememberedAccount.write([], to: defaults)
    XCTAssertEqual(RememberedAccount.read(from: defaults), [])
    defaults.set("{}", forKey: "money.zk.wallet.remembered-accounts")
    XCTAssertEqual(RememberedAccount.read(from: defaults), [])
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
