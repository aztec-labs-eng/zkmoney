package money.zk.walletengine

import androidx.fragment.app.FragmentActivity
import javax.crypto.Cipher
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * How the unlock's wait for its screen ends while the app is away: at the screen's next resume, or
 * as cancelled once Android closes it.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class UnlockPromptTest {
  private val cipher = Cipher.getInstance("AES/GCM/NoPadding")

  private fun started() = Robolectric.buildActivity(FragmentActivity::class.java).create().start()

  @Test
  fun androidClosingTheScreenEndsTheWaitingUnlockAsCancelled() = runTest {
    val screen = started()
    val unlock = async { UnlockPrompt(screen.get()).check(cipher, "ada") }
    runCurrent()
    assertFalse(unlock.isCompleted)

    screen.stop().destroy()
    runCurrent()
    assertEquals(UnlockCheck.CANCELLED, unlock.getCompleted())
  }

  @Test
  fun anUnlockOnAClosedScreenEndsAsCancelled() = runTest {
    val screen = started()
    screen.stop().destroy()
    val unlock = async { UnlockPrompt(screen.get()).check(cipher, "ada") }
    runCurrent()
    assertEquals(UnlockCheck.CANCELLED, unlock.getCompleted())
  }

  @Test
  fun theWaitEndsOnceTheScreenComesToTheFront() = runTest {
    val screen = started()
    val front = async { awaitInFront(screen.get()) }
    runCurrent()
    assertFalse(front.isCompleted)

    screen.resume()
    runCurrent()
    assertTrue(front.getCompleted())
  }
}
