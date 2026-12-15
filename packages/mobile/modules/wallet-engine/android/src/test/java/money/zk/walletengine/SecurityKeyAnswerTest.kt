package money.zk.walletengine

import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Which passkeys Android's answers put on a security key, so the app asks the key for them later
 * (internal-docs/mobile/android.md, "Signing in"). The rules are passkey-web's.
 */
class SecurityKeyAnswerTest {
  private fun created(attachment: String?, vararg transports: String): JSONObject {
    val response = JSONObject().put("transports", JSONArray(transports.toList()))
    return JSONObject().put("response", response).putOpt("authenticatorAttachment", attachment)
  }

  private fun signedIn(attachment: String?, flags: Int?): JSONObject {
    val response = JSONObject()
    if (flags != null) {
      val data = ByteArray(37).also { it[32] = flags.toByte() }
      response.put("authenticatorData", Base64.getUrlEncoder().withoutPadding().encodeToString(data))
    }
    return JSONObject().put("response", response).putOpt("authenticatorAttachment", attachment)
  }

  @Test
  fun aNewPasskeyReachedOnlyTheWaysAPhoneReachesAKeyIsOnAKey() {
    assertTrue(PasskeyPrompt.madeOnKey(created("cross-platform", "nfc")))
    assertTrue(PasskeyPrompt.madeOnKey(created("cross-platform", "nfc", "usb")))
  }

  @Test
  fun aNewPasskeyOnThisOrAnotherPhoneIsNot() {
    assertFalse(PasskeyPrompt.madeOnKey(created("platform", "internal", "hybrid")))
    assertFalse(PasskeyPrompt.madeOnKey(created("cross-platform", "hybrid", "internal")))
    assertFalse(PasskeyPrompt.madeOnKey(created("cross-platform", "hybrid")))
    assertFalse(PasskeyPrompt.madeOnKey(created("cross-platform", "usb", "hybrid")))
    assertFalse(PasskeyPrompt.madeOnKey(created("cross-platform")))
    assertFalse(PasskeyPrompt.madeOnKey(created(null, "usb")))
    assertFalse(PasskeyPrompt.madeOnKey(JSONObject().put("authenticatorAttachment", "cross-platform")))
  }

  @Test
  fun aSignInByAnotherDevicesPasskeyThatCannotBeBackedUpIsOnAKey() {
    assertTrue(PasskeyPrompt.signedOnKey(signedIn("cross-platform", 0x05)))
  }

  @Test
  fun aSignInOnThisPhoneOrByASyncedPasskeyIsNot() {
    assertFalse(PasskeyPrompt.signedOnKey(signedIn("platform", 0x05)))
    assertFalse(PasskeyPrompt.signedOnKey(signedIn("platform", 0x1d)))
    assertFalse(PasskeyPrompt.signedOnKey(signedIn("cross-platform", 0x1d)))
    assertFalse(PasskeyPrompt.signedOnKey(signedIn("cross-platform", null)))
    assertFalse(PasskeyPrompt.signedOnKey(signedIn(null, 0x05)))
  }
}
