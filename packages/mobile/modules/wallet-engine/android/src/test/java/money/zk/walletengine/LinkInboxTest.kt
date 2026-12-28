package money.zk.walletengine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The link the app holds for the wallet page (internal-docs/mobile/android.md, "Links"). The same on iOS (`LinkInboxTests.swift`). */
class LinkInboxTest {
  private var clock = 0L
  private var heard = 0
  private val inbox = LinkInbox { clock }.also { it.onLink = { heard++ } }

  /** Receives `url` as Android hands it over, split into its scheme and host. */
  private fun receive(url: String): Boolean {
    val scheme = url.substringBefore("://", "")
    val host = url.substringAfter("://", "").substringBefore('/').substringBefore('#').substringBefore('?')
    return inbox.receive(scheme.ifEmpty { null }, host.ifEmpty { null }, url)
  }

  /** The page takes the link the app hands it, and answers it. */
  private fun open(): String? = inbox.next()?.also { assertTrue(inbox.answered(it)) }

  @Test
  fun keepsHttpsLinksOnZkMoneyAndItsSubdomains() {
    for (url in listOf(
      "https://zk.money/p#AAAA",
      "https://wallet.zk.money/link#AAAA",
      "https://dev.zk.money/r#AAAA",
      "https://wallet.dev.zk.money/pay/ada",
      "https://Wallet.ZK.money/connect#AAAA",
      "https://zk.money/s#AAAA",
      "https://wallet.zk.money/split#AAAA",
    )) {
      assertTrue(url, receive(url))
      assertEquals(url, open())
      inbox.done()
    }
    assertEquals(7, heard)
  }

  @Test
  fun refusesEveryOtherUrl() {
    for (url in listOf(
      "http://zk.money/p#AAAA",
      "zkmoney://p#AAAA",
      "money.zk.mobile://p#AAAA",
      "https://zk.money.example.com/p#AAAA",
      "https://notzk.money/p#AAAA",
      "https://example.com/zk.money#AAAA",
      "https:///p#AAAA",
    )) {
      assertFalse(url, receive(url))
    }
    assertNull(inbox.next())
    assertEquals(0, heard)
  }

  @Test
  fun aReloadedPageGetsTheLinkAgainUntilTheAppIsDone() {
    assertNull(inbox.next())
    receive("https://zk.money/p#a")
    assertEquals("https://zk.money/p#a", open())
    assertEquals("https://zk.money/p#a", open())
    inbox.done()
    assertNull(inbox.next())
  }

  @Test
  fun aPageThatCannotAnswerLeavesTheLinkHeld() {
    receive("https://zk.money/p#a")
    assertEquals("https://zk.money/p#a", inbox.next())
    inbox.done()
    assertEquals("https://zk.money/p#a", inbox.next())
  }

  @Test
  fun aNewerLinkGoesToThePageFirst() {
    receive("https://zk.money/p#a")
    open()
    receive("https://zk.money/r#b")
    assertEquals("https://zk.money/r#b", open())
    inbox.done()
    assertNull(inbox.next())
  }

  @Test
  fun aLinkThatArrivesWhileThePageReadsAnotherWaitsForItsTurn() {
    receive("https://zk.money/p#a")
    val reading = inbox.next()!!
    receive("https://zk.money/r#b")
    assertFalse(inbox.answered(reading))
    assertEquals("https://zk.money/r#b", inbox.next())
  }

  @Test
  fun closingTheLastLinkKeepsTheOneThePageStillReads() {
    receive("https://zk.money/p#a")
    open()
    receive("https://zk.money/r#b")
    val reading = inbox.next()!!
    inbox.done()
    assertTrue(inbox.answered(reading))
    assertEquals("https://zk.money/r#b", inbox.next())
  }

  @Test
  fun theBrowserTakesTheCurrentLinkWhichTheAppForgets() {
    assertNull(inbox.toBrowser())
    receive("https://zk.money/p#a")
    assertNull(inbox.toBrowser())
    open()
    assertEquals("https://zk.money/p#a", inbox.toBrowser())
    assertNull(inbox.toBrowser())
    assertNull(inbox.next())
  }

  @Test
  fun dropsTheLinkTheBrowserHandsBackForFiveSeconds() {
    receive("https://zk.money/p#a")
    open()
    inbox.toBrowser()
    clock += 4_999
    assertFalse(receive("https://zk.money/p#a"))
    assertTrue(receive("https://zk.money/p#b"))
    open()
    clock += 1
    assertTrue(receive("https://zk.money/p#a"))
  }
}
