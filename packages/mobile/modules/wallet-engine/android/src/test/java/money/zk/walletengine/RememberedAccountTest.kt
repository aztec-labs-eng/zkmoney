package money.zk.walletengine

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The accounts the phone remembers across sign-ins and sign-outs (internal-docs/mobile/README.md, "Signing
 * in"). The rules are the same on iOS (`RememberedAccountTests.swift`).
 */
class RememberedAccountTest {
  private val ada = RememberedAccount("ada", "a1")
  private val bob = RememberedAccount("bob", "b2")
  private val opensBob = """{"ok":true,"value":{"address":"0x1","tag":"bob"}}"""
  private val slot = "0123456789abcdef0123456789abcdef"
  private val opensBobWithKey = """{"ok":true,"value":{"address":"0x1","tag":"bob","phoneKeySlot":"$slot"}}"""
  private val bobWithKey = RememberedAccount("bob", "b2", phoneKeySlot = slot)

  @Test
  fun `a sign-in puts its account first`() {
    assertEquals(listOf(bob), RememberedAccount.after(opensBob, "b2", emptyList()))
    assertEquals(listOf(bob, ada), RememberedAccount.after(opensBob, "b2", listOf(ada)))
    assertEquals(listOf(bob, ada), RememberedAccount.after(opensBob, "b2", listOf(ada, bob)))
  }

  @Test
  fun `another passkey of the same account takes its place`() {
    val older = RememberedAccount("bob", "b1")
    assertEquals(listOf(bob, ada), RememberedAccount.after(opensBob, "b2", listOf(ada, older)))
  }

  @Test
  fun `a sign-up's account registers until the app says it has`() {
    val signedUp = RememberedAccount.after(opensBob, "b2", listOf(ada), signingUp = true)
    val registering = RememberedAccount("bob", "b2", registering = true)
    assertEquals(listOf(registering, ada), signedUp)
    // Opening it again, as a fingerprint does, keeps it registering.
    assertEquals(listOf(registering, ada), RememberedAccount.after(opensBob, "b2", signedUp))
    assertEquals(listOf(bob, ada), RememberedAccount.registered("bob", signedUp))
    assertEquals(signedUp, RememberedAccount.registered("cat", signedUp))
  }

  @Test
  fun `a refused sign-in leaves the accounts remembered`() {
    val refused = """{"ok":false,"failure":{"code":"account.unlockFailed"}}"""
    assertEquals(listOf(ada), RememberedAccount.after(refused, "b2", listOf(ada)))
    assertEquals(listOf(ada), RememberedAccount.after("not json", "b2", listOf(ada)))
    assertEquals(emptyList<RememberedAccount>(), RememberedAccount.after(refused, "b2", emptyList()))
  }

  @Test
  fun `an account with no tag leaves none remembered`() {
    for (reply in listOf(
      """{"ok":true,"value":{"address":"0x1"}}""",
      """{"ok":true,"value":{"address":"0x1","tag":""}}""",
      """{"ok":true,"value":{"address":"0x1","tag":null}}""",
    )) {
      assertEquals(reply, emptyList<RememberedAccount>(), RememberedAccount.after(reply, "b2", listOf(ada)))
    }
  }

  @Test
  fun `a sign-in keeps the passkeys its reply names`() {
    val named =
      """{"ok":true,"value":{"address":"0x1","tag":"bob","passkeys":""" +
        """[{"credentialId":"b1"},{"credentialId":"b2","backup":true},{"credentialId":""},{}]}}"""
    val both = listOf(RememberedPasskey("b1"), RememberedPasskey("b2", backup = true))
    val signedIn = RememberedAccount.after(named, "b2", listOf(ada))
    assertEquals(listOf(RememberedAccount("bob", "b2", passkeys = both), ada), signedIn)
    // A reply that names none, as a sign-up's or a read that failed, keeps the ones the phone knew.
    val again = RememberedAccount.after(opensBob, "b1", signedIn)
    assertEquals(listOf(RememberedAccount("bob", "b1", passkeys = both), ada), again)
    val registering = RememberedAccount("bob", "b1", registering = true, passkeys = both)
    assertEquals(
      listOf(RememberedAccount("bob", "b1", passkeys = both)),
      RememberedAccount.registered("bob", listOf(registering)),
    )
  }

  @Test
  fun `a sign-in keeps where each passkey lives, and what the phone knew`() {
    val signedUp =
      listOf(RememberedAccount("bob", "b1", passkeys = listOf(RememberedPasskey("b1", manager = "1Password"))))
    // A reply that says where a passkey lives replaces what the phone knew of it.
    val named =
      """{"ok":true,"value":{"address":"0x1","tag":"bob","passkeys":""" +
        """[{"credentialId":"b1","manager":"Apple Passwords"},""" +
        """{"credentialId":"b2","backup":true,"securityKey":true}]}}"""
    assertEquals(
      listOf(
        RememberedPasskey("b1", manager = "Apple Passwords"),
        RememberedPasskey("b2", backup = true, securityKey = true),
      ),
      RememberedAccount.after(named, "b2", signedUp).first().passkeys,
    )
    // One that names a passkey without saying where it lives keeps what the phone knew of it.
    val unnamed =
      """{"ok":true,"value":{"address":"0x1","tag":"bob","passkeys":""" +
        """[{"credentialId":"b1"},{"credentialId":"b2","backup":true,"manager":""}]}}"""
    assertEquals(
      listOf(RememberedPasskey("b1", manager = "1Password"), RememberedPasskey("b2", backup = true)),
      RememberedAccount.after(unnamed, "b2", signedUp).first().passkeys,
    )
  }

  @Test
  fun `the reply names the slot of the account's phone key`() {
    assertEquals(listOf(bobWithKey, ada), RememberedAccount.after(opensBobWithKey, "b2", listOf(ada)))
    // The key a phone made before accounts had slots.
    val slotless = """{"ok":true,"value":{"address":"0x1","tag":"bob","phoneKeySlot":""}}"""
    assertEquals(listOf(bob.copy(phoneKeySlot = "")), RememberedAccount.after(slotless, "b2", emptyList()))
    // A reply that names none drops the one remembered.
    for (reply in listOf(
      opensBob,
      """{"ok":true,"value":{"address":"0x1","tag":"bob","phoneKeySlot":null}}""",
      """{"ok":true,"value":{"address":"0x1","tag":"bob","phoneKeySlot":1}}""",
    )) {
      assertEquals(reply, listOf(bob), RememberedAccount.after(reply, "b2", listOf(bobWithKey)))
    }
  }

  @Test
  fun `registering keeps the phone key's slot`() {
    val signedUp = RememberedAccount.after(opensBobWithKey, "b2", listOf(ada), signingUp = true)
    assertEquals(listOf(bobWithKey.copy(registering = true), ada), signedUp)
    assertEquals(listOf(bobWithKey, ada), RememberedAccount.registered("bob", signedUp))
  }

  @Test
  fun `the phone key signs in to the registered accounts whose key is ready`() {
    val ready = PhoneKeySlot.of(slot)!!
    val remembered = listOf(
      RememberedAccount("eve", "e5", phoneKeySlot = "f123456789abcdef0123456789abcdef"),
      bobWithKey,
      ada,
      RememberedAccount("cat", "c3", registering = true, phoneKeySlot = slot),
      RememberedAccount("fay", "f6", phoneKeySlot = "not a slot"),
      RememberedAccount("dan", "d4", phoneKeySlot = ""),
    )
    assertEquals(
      listOf("b2", "d4"),
      RememberedAccount.phoneKeySignIns(remembered) { it.name == ready.name || it.name.isEmpty() },
    )
    assertEquals(emptyList<String>(), RememberedAccount.phoneKeySignIns(remembered) { false })
    assertEquals(emptyList<String>(), RememberedAccount.phoneKeySignIns(emptyList()) { true })
  }

  @Test
  fun `a sign-in with the phone key finds the account that lists it`() {
    val slotless = RememberedAccount("dan", "d4", phoneKeySlot = "")
    val fay = RememberedAccount("fay", "f6", phoneKeySlot = "not a slot")
    val remembered = listOf(ada, bobWithKey, slotless, fay)
    val (account, found) = RememberedAccount.withPhoneKey("b2", remembered)!!
    assertEquals(bobWithKey, account)
    assertEquals(slot, found.name)
    assertEquals("", RememberedAccount.withPhoneKey("d4", remembered)?.second?.name)
    for (credentialId in listOf("a1", "f6", "z9")) {
      assertNull(credentialId, RememberedAccount.withPhoneKey(credentialId, remembered))
    }
  }

  @Test
  fun `removing an account keeps the others`() {
    assertEquals(listOf(bob), RememberedAccount.removing("a1", listOf(bob, ada)))
    assertEquals(listOf(ada), RememberedAccount.removing("b2", listOf(bob, ada)))
    assertEquals(listOf(bob, ada), RememberedAccount.removing("c3", listOf(bob, ada)))
  }

  @Test
  fun `the app reads them back as the JSON they were kept as`() {
    val registering = RememberedAccount("bob", "b2", registering = true)
    val json = RememberedAccount.json(listOf(registering, ada))
    val items = JSONArray(json)
    assertEquals(2, items.length())
    assertEquals(true, items.getJSONObject(0).get("registering"))
    assertEquals(setOf("tag", "credentialId"), items.getJSONObject(1).keys().asSequence().toSet())
    assertEquals(listOf(registering, ada), RememberedAccount.parse(json, null))
    val withBackup =
      RememberedAccount(
        "cat",
        "c1",
        passkeys = listOf(RememberedPasskey("c1"), RememberedPasskey("c2", true, "1Password", true)),
      )
    val kept = RememberedAccount.json(listOf(withBackup))
    val passkeys = JSONArray(kept).getJSONObject(0).getJSONArray("passkeys")
    assertEquals(setOf("credentialId"), passkeys.getJSONObject(0).keys().asSequence().toSet())
    assertEquals("c2", passkeys.getJSONObject(1).get("credentialId"))
    assertEquals(true, passkeys.getJSONObject(1).get("backup"))
    assertEquals("1Password", passkeys.getJSONObject(1).get("manager"))
    assertEquals(true, passkeys.getJSONObject(1).get("securityKey"))
    assertEquals(listOf(withBackup), RememberedAccount.parse(kept, null))
    assertEquals(listOf(ada), RememberedAccount.parse("""[{"tag":"ada","credentialId":"a1"},{},1]""", null))
    for (list in listOf("", "{}", "not json")) {
      assertEquals(list, emptyList<RememberedAccount>(), RememberedAccount.parse(list, null))
    }
  }

  @Test
  fun `the phone keeps the phone key's slot`() {
    val slotless = RememberedAccount("dan", "d4", phoneKeySlot = "")
    val json = RememberedAccount.json(listOf(bobWithKey, slotless, ada))
    val items = JSONArray(json)
    assertEquals(slot, items.getJSONObject(0).get("phoneKeySlot"))
    assertEquals("", items.getJSONObject(1).get("phoneKeySlot"))
    assertEquals(setOf("tag", "credentialId"), items.getJSONObject(2).keys().asSequence().toSet())
    assertEquals(listOf(bobWithKey, slotless, ada), RememberedAccount.parse(json, null))
    // A list an earlier build kept, before accounts named their phone key.
    val earlier = """[{"tag":"bob","credentialId":"b2","registering":true},{"tag":"ada","credentialId":"a1"}]"""
    assertEquals(listOf(bob.copy(registering = true), ada), RememberedAccount.parse(earlier, null))
  }

  @Test
  fun `the list starts from the one account an earlier build kept`() {
    val legacy = """{"tag":"ada","credentialId":"a1"}"""
    assertEquals(listOf(ada.copy(registering = true)), RememberedAccount.parse(null, legacy))
    assertEquals(listOf(bob), RememberedAccount.parse("""[{"tag":"bob","credentialId":"b2"}]""", legacy))
    for (json in listOf(null, "", "{}", """{"tag":"ada"}""", """{"tag":1,"credentialId":"a1"}""")) {
      assertEquals(json, emptyList<RememberedAccount>(), RememberedAccount.parse(null, json))
    }
  }
}
