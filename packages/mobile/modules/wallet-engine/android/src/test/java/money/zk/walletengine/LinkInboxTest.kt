package money.zk.walletengine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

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

  @Test
  fun keepsHttpsLinksOnZkMoneyAndItsSubdomains() {
    for (url in listOf(
      "https://zk.money/p#AAAA",
      "https://wallet.zk.money/link#AAAA",
      "https://staging.zk.money/r#AAAA",
      "https://wallet.staging.zk.money/pay/ada",
      "https://Wallet.ZK.money/connect#AAAA",
    )) {
      assertTrue(url, receive(url))
      assertEquals(url, inbox.take())
    }
    assertEquals(5, heard)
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
    assertNull(inbox.take())
    assertEquals(0, heard)
  }

  @Test
  fun thePageReadsALinkOnceAndTheBrowserTakesIt() {
    assertNull(inbox.take())
    assertNull(inbox.toBrowser())
    receive("https://zk.money/p#a")
    receive("https://zk.money/r#b")
    assertEquals("https://zk.money/r#b", inbox.take())
    assertNull(inbox.take())
    assertEquals("https://zk.money/r#b", inbox.toBrowser())
    assertNull(inbox.toBrowser())
  }

  @Test
  fun dropsTheLinkTheBrowserHandsBackForFiveSeconds() {
    receive("https://zk.money/p#a")
    inbox.take()
    inbox.toBrowser()
    clock += 4_999
    assertFalse(receive("https://zk.money/p#a"))
    assertTrue(receive("https://zk.money/p#b"))
    inbox.take()
    clock += 1
    assertTrue(receive("https://zk.money/p#a"))
  }
}
