package money.zk.walletengine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppLifecycleTest {
  /** Android's side: the service, whether Android allows it, and where the app is. */
  private class Phone(var foreground: Boolean = true) {
    var allows = true
    var starts = 0
    var running = false
    val told = mutableListOf<String>()
    val lifecycle = AppLifecycle(
      keepAlive = {
        check(!running) { "started the service while it ran" }
        starts++
        running = allows
        allows
      },
      release = { running = false },
      inForeground = { foreground },
    ).also { it.tell = { event -> told += event } }

    fun leave() {
      foreground = false
      lifecycle.left()
    }

    fun returnToApp() {
      foreground = true
      lifecycle.returned()
    }
  }

  @Test
  fun `leaving with no work tells the page and starts nothing`() {
    val phone = Phone()
    phone.leave()
    assertEquals(listOf("background"), phone.told)
    assertEquals(0, phone.starts)
  }

  @Test
  fun `leaving with the page's work starts the service once, and returning stops it`() {
    val phone = Phone()
    phone.lifecycle.pageWorkStarted()
    assertEquals(0, phone.starts)
    phone.leave()
    phone.lifecycle.pageWorkStarted()
    phone.lifecycle.hold()
    assertEquals(1, phone.starts)
    assertTrue(phone.running)
    phone.returnToApp()
    assertFalse(phone.running)
    assertEquals(listOf("background", "foreground"), phone.told)
  }

  @Test
  fun `a refused start tells the page its time expired`() {
    val phone = Phone()
    phone.allows = false
    phone.lifecycle.pageWorkStarted()
    phone.leave()
    assertEquals(listOf("background", "expired"), phone.told)
    assertFalse(phone.running)
  }

  @Test
  fun `a timeout tells the page, and the next leave starts the service again while the work runs`() {
    val phone = Phone()
    phone.lifecycle.pageWorkStarted()
    phone.leave()
    phone.lifecycle.expired()
    assertFalse(phone.running)
    assertEquals(listOf("background", "expired"), phone.told)
    phone.returnToApp()
    phone.leave()
    assertEquals(2, phone.starts)
    assertTrue(phone.running)
  }

  @Test
  fun `overlapping work starts the service once and stops it only when both end`() {
    val phone = Phone()
    phone.lifecycle.pageWorkStarted()
    val proof = phone.lifecycle.hold()
    phone.leave()
    assertEquals(1, phone.starts)
    proof.end()
    proof.end()
    assertTrue(phone.running)
    phone.lifecycle.pageWorkEnded()
    assertFalse(phone.running)
  }

  @Test
  fun `work that starts while the app is away starts the service`() {
    val phone = Phone()
    phone.leave()
    assertEquals(0, phone.starts)
    phone.lifecycle.hold()
    assertEquals(1, phone.starts)
    assertTrue(phone.running)
  }

  @Test
  fun `each page that loads hears once where the app is`() {
    val phone = Phone(foreground = false)
    phone.lifecycle.pagePosted()
    phone.lifecycle.pagePosted()
    assertEquals(listOf("background"), phone.told)
    phone.lifecycle.pageReplaced()
    phone.foreground = true
    phone.lifecycle.pagePosted()
    assertEquals(listOf("background", "foreground"), phone.told)
  }

  @Test
  fun `a page that loads again ends the last page's work`() {
    val phone = Phone()
    phone.lifecycle.pageWorkStarted()
    phone.leave()
    phone.lifecycle.pageReplaced()
    assertFalse(phone.running)
    phone.returnToApp()
    phone.leave()
    assertEquals(1, phone.starts)
  }
}
