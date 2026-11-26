package money.zk.walletengine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The account the phone remembers across sign-ins and sign-outs (docs/mobile/README.md, "Signing
 * in"). The rules are the same on iOS (`RememberedAccountTests.swift`).
 */
class RememberedAccountTest {
  private val ada = RememberedAccount("ada", "a1")

  @Test
  fun `a sign-in remembers its account, in place of the one before`() {
    val reply = """{"ok":true,"value":{"address":"0x1","tag":"bob"}}"""
    val bob = RememberedAccount("bob", "b2")
    assertEquals(bob, RememberedAccount.after(reply, "b2", null))
    assertEquals(bob, RememberedAccount.after(reply, "b2", ada))
  }

  @Test
  fun `a refused sign-in leaves the account remembered`() {
    val refused = """{"ok":false,"failure":{"code":"account.unlockFailed"}}"""
    assertEquals(ada, RememberedAccount.after(refused, "b2", ada))
    assertEquals(ada, RememberedAccount.after("not json", "b2", ada))
    assertNull(RememberedAccount.after(refused, "b2", null))
  }

  @Test
  fun `an account with no tag leaves none remembered`() {
    for (reply in listOf(
      """{"ok":true,"value":{"address":"0x1"}}""",
      """{"ok":true,"value":{"address":"0x1","tag":""}}""",
      """{"ok":true,"value":{"address":"0x1","tag":null}}""",
    )) {
      assertNull(reply, RememberedAccount.after(reply, "b2", ada))
    }
  }

  @Test
  fun `the app reads it back as the JSON it was kept as`() {
    assertEquals(ada, RememberedAccount.parse(ada.json()))
    for (json in listOf(null, "", "{}", """{"tag":"ada"}""", """{"tag":1,"credentialId":"a1"}""")) {
      assertNull(json, RememberedAccount.parse(json))
    }
  }
}
