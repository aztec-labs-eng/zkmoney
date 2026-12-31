import XCTest

@testable import WalletEngine

/// The link the app holds for the wallet page (internal-docs/mobile/README.md, "Links"). The same on
/// Android (`LinkInboxTest.kt`).
final class LinkInboxTests: XCTestCase {
  private var clock: TimeInterval = 0
  private var heard = 0
  private lazy var inbox: LinkInbox = {
    let inbox = LinkInbox { [unowned self] in clock }
    inbox.onLink = { [unowned self] in heard += 1 }
    return inbox
  }()

  private func receive(_ text: String) -> Bool {
    inbox.receive(URL(string: text)!)
  }

  /// The page takes the link the app hands it, and answers it.
  private func open() -> String? {
    guard let url = inbox.next() else { return nil }
    XCTAssertTrue(inbox.answered(url))
    return url.absoluteString
  }

  func testKeepsHttpsLinksOnZkMoneyAndItsSubdomains() {
    for url in [
      "https://zk.money/p#AAAA",
      "https://wallet.zk.money/link#AAAA",
      "https://dev.zk.money/r#AAAA",
      "https://wallet.dev.zk.money/pay/ada",
      "https://Wallet.ZK.money/connect#AAAA",
      "https://zk.money/s#AAAA",
      "https://wallet.zk.money/split#AAAA",
    ] {
      XCTAssertTrue(receive(url), url)
      XCTAssertEqual(open(), url)
      inbox.done()
    }
    XCTAssertEqual(heard, 7)
  }

  func testRefusesEveryOtherURL() {
    for url in [
      "http://zk.money/p#AAAA",
      "zkmoney://p#AAAA",
      "money.zk.mobile://p#AAAA",
      "https://zk.money.example.com/p#AAAA",
      "https://notzk.money/p#AAAA",
      "https://example.com/zk.money#AAAA",
      "https:///p#AAAA",
    ] {
      XCTAssertFalse(receive(url), url)
    }
    XCTAssertNil(inbox.next())
    XCTAssertEqual(heard, 0)
  }

  func testAReloadedPageGetsTheLinkAgainUntilTheAppIsDone() {
    XCTAssertNil(inbox.next())
    _ = receive("https://zk.money/p#a")
    XCTAssertEqual(open(), "https://zk.money/p#a")
    XCTAssertEqual(open(), "https://zk.money/p#a")
    inbox.done()
    XCTAssertNil(inbox.next())
  }

  func testAPageThatCannotAnswerLeavesTheLinkHeld() {
    _ = receive("https://zk.money/p#a")
    XCTAssertEqual(inbox.next()?.absoluteString, "https://zk.money/p#a")
    inbox.done()
    XCTAssertEqual(inbox.next()?.absoluteString, "https://zk.money/p#a")
  }

  func testANewerLinkGoesToThePageFirst() {
    _ = receive("https://zk.money/p#a")
    _ = open()
    _ = receive("https://zk.money/r#b")
    XCTAssertEqual(open(), "https://zk.money/r#b")
    inbox.done()
    XCTAssertNil(inbox.next())
  }

  func testALinkThatArrivesWhileThePageReadsAnotherWaitsForItsTurn() {
    _ = receive("https://zk.money/p#a")
    let reading = inbox.next()!
    _ = receive("https://zk.money/r#b")
    XCTAssertFalse(inbox.answered(reading))
    XCTAssertEqual(inbox.next()?.absoluteString, "https://zk.money/r#b")
  }

  func testClosingTheLastLinkKeepsTheOneThePageStillReads() {
    _ = receive("https://zk.money/p#a")
    _ = open()
    _ = receive("https://zk.money/r#b")
    let reading = inbox.next()!
    inbox.done()
    XCTAssertTrue(inbox.answered(reading))
    XCTAssertEqual(inbox.next()?.absoluteString, "https://zk.money/r#b")
  }

  func testSafariTakesTheCurrentLinkWhichTheAppForgets() {
    XCTAssertNil(inbox.toBrowser())
    _ = receive("https://zk.money/p#a")
    XCTAssertNil(inbox.toBrowser())
    _ = open()
    XCTAssertEqual(inbox.toBrowser()?.absoluteString, "https://zk.money/p#a")
    XCTAssertNil(inbox.toBrowser())
    XCTAssertNil(inbox.next())
  }

  func testDropsTheLinkSafariHandsBackForFiveSeconds() {
    _ = receive("https://zk.money/p#a")
    _ = open()
    _ = inbox.toBrowser()
    clock += 4.999
    XCTAssertFalse(receive("https://zk.money/p#a"))
    XCTAssertTrue(receive("https://zk.money/p#b"))
    _ = open()
    clock += 0.001
    XCTAssertTrue(receive("https://zk.money/p#a"))
  }
}
