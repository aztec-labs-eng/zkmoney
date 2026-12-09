package money.zk.walletengine

import androidx.credentials.exceptions.domerrors.ConstraintError
import androidx.credentials.exceptions.domerrors.NotAllowedError
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The refusal on a phone with no screen lock, as the app's JavaScript and the page read it. */
class NoScreenLockTest {
  @Test
  fun readsCredentialManagersRefusalForWantOfAScreenLock() {
    assertTrue(PasskeyPrompt.lockMissing(ConstraintError(), "Screen lock is missing."))
  }

  @Test
  fun leavesAnyOtherRefusalAsItCame() {
    assertFalse(PasskeyPrompt.lockMissing(ConstraintError(), "Resident key is not supported."))
    assertFalse(PasskeyPrompt.lockMissing(ConstraintError(), null))
    assertFalse(PasskeyPrompt.lockMissing(NotAllowedError(), "Screen lock is missing."))
  }

  @Test
  fun reachesTheAppByTheCodeItMaps() {
    assertEquals("WalletEngineNoScreenLock", NoScreenLockException().code)
  }

  @Test
  fun answersThePageWithItsRefusal() {
    val answer = JSONObject(PasskeyCreator.NO_SCREEN_LOCK)
    assertEquals(setOf("refused"), answer.keys().asSequence().toSet())
    assertEquals("noScreenLock", answer.getString("refused"))
  }
}
