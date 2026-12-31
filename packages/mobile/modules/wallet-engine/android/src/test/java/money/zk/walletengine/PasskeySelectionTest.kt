package money.zk.walletengine

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * What a creation asks of the authenticator (internal-docs/mobile/android.md, "Creating a
 * passkey"). A sign-in finds a passkey without its id only when it is discoverable.
 */
class PasskeySelectionTest {
  private val signUpId = ByteArray(16) { 1 }

  @Test
  fun everyPasskeyIsDiscoverableWithUserVerification() {
    val cases = mapOf(
      "sign-up" to null,
      "backup on a security key" to PasskeyBackup(signUpId, onSecurityKey = true),
      "backup in a manager" to PasskeyBackup(signUpId, onSecurityKey = false),
    )
    for ((case, backup) in cases) {
      val selection = PasskeyPrompt.selection(backup)
      assertEquals(case, "required", selection.getString("residentKey"))
      assertEquals(case, true, selection.getBoolean("requireResidentKey"))
      assertEquals(case, "required", selection.getString("userVerification"))
    }
  }

  @Test
  fun aBackupNamesWhereItGoesAndASignUpLeavesItToTheSheet() {
    val cases = mapOf(
      null to null,
      PasskeyBackup(signUpId, onSecurityKey = true) to "cross-platform",
      PasskeyBackup(signUpId, onSecurityKey = false) to "platform",
    )
    for ((backup, attachment) in cases) {
      val selection = PasskeyPrompt.selection(backup)
      assertEquals(attachment, selection.optString("authenticatorAttachment").ifEmpty { null })
    }
  }
}
