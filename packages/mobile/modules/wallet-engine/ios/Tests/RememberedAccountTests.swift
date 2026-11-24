import XCTest

@testable import WalletEngine

/// The account the phone remembers across sign-ins and sign-outs (docs/mobile/README.md,
/// "Signing in"). The rules are the same on Android (`RememberedAccountTest.kt`).
final class RememberedAccountTests: XCTestCase {
  private let ada = RememberedAccount(tag: "ada", credentialId: "a1")

  func testASignInRemembersItsAccount() {
    let reply = #"{"ok":true,"value":{"address":"0x1","tag":"bob"}}"#
    XCTAssertEqual(
      RememberedAccount.after(reply: reply, credentialId: "b2", remembered: nil),
      RememberedAccount(tag: "bob", credentialId: "b2"))
    XCTAssertEqual(
      RememberedAccount.after(reply: reply, credentialId: "b2", remembered: ada),
      RememberedAccount(tag: "bob", credentialId: "b2"))
  }

  func testARefusedSignInLeavesTheAccountRemembered() {
    let refused = #"{"ok":false,"failure":{"code":"account.unlockFailed"}}"#
    XCTAssertEqual(RememberedAccount.after(reply: refused, credentialId: "b2", remembered: ada), ada)
    XCTAssertEqual(RememberedAccount.after(reply: "not json", credentialId: "b2", remembered: ada), ada)
    XCTAssertNil(RememberedAccount.after(reply: refused, credentialId: "b2", remembered: nil))
  }

  func testAnAccountWithNoTagLeavesNoneRemembered() {
    for reply in [
      #"{"ok":true,"value":{"address":"0x1"}}"#,
      #"{"ok":true,"value":{"address":"0x1","tag":""}}"#,
    ] {
      XCTAssertNil(RememberedAccount.after(reply: reply, credentialId: "b2", remembered: ada), reply)
    }
  }

  func testThePhoneKeepsItUntilForgotten() throws {
    let suite = "RememberedAccountTests"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    XCTAssertNil(RememberedAccount.read(from: defaults))
    RememberedAccount.write(ada, to: defaults)
    XCTAssertEqual(RememberedAccount.read(from: defaults), ada)
    let json = try XCTUnwrap(ada.json)
    let fields = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: String])
    XCTAssertEqual(fields, ["tag": "ada", "credentialId": "a1"])
    RememberedAccount.write(nil, to: defaults)
    XCTAssertNil(RememberedAccount.read(from: defaults))
    defaults.set("{}", forKey: "money.zk.wallet.remembered-account")
    XCTAssertNil(RememberedAccount.read(from: defaults))
  }
}
