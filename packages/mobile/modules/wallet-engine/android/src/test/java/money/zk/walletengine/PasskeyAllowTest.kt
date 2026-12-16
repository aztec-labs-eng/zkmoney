package money.zk.walletengine

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/**
 * What a sign-in that names passkeys tells Credential Manager: each id, a key's over the ways a
 * phone reaches a key, and which kind of sheet to lead with (internal-docs/mobile/android.md,
 * "Signing in").
 */
class PasskeyAllowTest {
  private val phone = PasskeyPrompt.Allowed(byteArrayOf(1, 2), onSecurityKey = false)
  private val key = PasskeyPrompt.Allowed(byteArrayOf(3, 4), onSecurityKey = true)

  private fun asked(vararg allowed: PasskeyPrompt.Allowed) =
    JSONObject().also { PasskeyPrompt.allowAmong(it, allowed.toList()) }

  private fun transports(options: JSONObject, at: Int) =
    options.getJSONArray("allowCredentials").getJSONObject(at).optJSONArray("transports")?.toString()

  private fun hints(options: JSONObject) = options.getJSONArray("hints").toString()

  @Test
  fun onePasskeyOnThePhoneIsAskedWithNoHint() {
    val options = asked(phone)
    assertEquals("AQI", options.getJSONArray("allowCredentials").getJSONObject(0).getString("id"))
    assertEquals(null, transports(options, 0))
    assertFalse(options.has("hints"))
  }

  @Test
  fun onePasskeyOnAKeyIsAskedOfAKey() {
    val options = asked(key)
    assertEquals("""["usb","nfc"]""", transports(options, 0))
    assertEquals("""["security-key"]""", hints(options))
  }

  @Test
  fun aMixLeadsWithTheLastUsedOnesKind() {
    val phoneFirst = asked(phone, key)
    assertEquals(2, phoneFirst.getJSONArray("allowCredentials").length())
    assertEquals(null, transports(phoneFirst, 0))
    assertEquals("""["usb","nfc"]""", transports(phoneFirst, 1))
    assertEquals("""["client-device","security-key"]""", hints(phoneFirst))
    assertEquals("""["security-key","client-device"]""", hints(asked(key, phone)))
  }

  @Test
  fun passkeysAllOnKeysAreAskedOfAKey() {
    assertEquals("""["security-key"]""", hints(asked(key, key)))
  }
}
