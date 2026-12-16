package money.zk.walletengine

import androidx.fragment.app.FragmentActivity
import javax.crypto.Cipher
import kotlin.time.Duration.Companion.seconds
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
 * The unlock's wait for its screen, as Android moves that screen while the app is away. A wait that
 * never ends leaves the app on its loading screen, so each case has a short timeout.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class UnlockPromptTest {
  private val cipher = Cipher.getInstance("AES/GCM/NoPadding")

  @Test
  fun androidClosingTheScreenEndsTheWaitingUnlockAsCancelled() = runTest(timeout = 5.seconds) {
    val screen = Robolectric.buildActivity(FragmentActivity::class.java).create().start()
    val unlock = async { UnlockPrompt(screen.get()).check(cipher, "ada") }
    runCurrent()
    assertFalse(unlock.isCompleted)

    screen.stop().destroy()
    assertEquals(UnlockCheck.CANCELLED, unlock.await())
  }

  @Test
  fun anUnlockOnAClosedScreenEndsAsCancelled() = runTest(timeout = 5.seconds) {
    val screen = Robolectric.buildActivity(FragmentActivity::class.java).create().start()
    screen.stop().destroy()
    assertEquals(UnlockCheck.CANCELLED, UnlockPrompt(screen.get()).check(cipher, "ada"))
  }

  @Test
  fun theWaitEndsOnceTheScreenComesToTheFront() = runTest(timeout = 5.seconds) {
    val screen = Robolectric.buildActivity(FragmentActivity::class.java).create().start()
    val front = async { awaitInFront(screen.get()) }
    runCurrent()
    assertFalse(front.isCompleted)

    screen.resume()
    assertTrue(front.await())
  }
}
