package money.zk.walletengine

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** The cases of handoffs/signer-wait-for-front.md, timed from the confirm, on virtual time. */
@OptIn(ExperimentalCoroutinesApi::class)
class SigningWindowTest {
  private companion object {
    const val REFUSED = "no confirmed payment is waiting for a signature"
  }

  /** The phone: whether the app is in front, the window, and when each passkey sheet came up. */
  private class Phone(private val test: TestScope) {
    val front = MutableStateFlow(true)
    val sheets = mutableListOf<Long>()
    private val window = SigningWindow { test.testScheduler.currentTime }

    /** The person confirms a payment, whose request runs until the returned deferred completes. */
    fun confirm(): CompletableDeferred<Unit> {
      val ends = CompletableDeferred<Unit>()
      test.backgroundScope.launch { window.approving { ends.await() } }
      test.runCurrent()
      return ends
    }

    /** The page asks for the signature: the reply, or the refusal's words. */
    fun sign(answer: String = "signature", during: suspend () -> Unit = {}): Deferred<String> {
      val reply = test.backgroundScope.async {
        try {
          window.sign(
            inFront = { front.value },
            awaitFront = { deadline ->
              withTimeoutOrNull(deadline - test.testScheduler.currentTime) { front.first { it } } != null
            },
            made = { it == "signature" },
          ) {
            sheets += test.testScheduler.currentTime
            during()
            answer
          }
        } catch (e: EngineException) {
          e.message.orEmpty()
        }
      }
      test.runCurrent()
      return reply
    }

    /** Moves the clock to `ms` from the confirm, and runs what was waiting for it. */
    fun at(ms: Long) {
      test.testScheduler.advanceTimeBy(ms - test.testScheduler.currentTime)
      test.runCurrent()
    }

    fun comesBack() {
      front.value = true
      test.runCurrent()
    }

    fun goesAway() {
      front.value = false
      test.runCurrent()
    }
  }

  @Test
  fun `in front, the sheet shows at once`() = runTest {
    val phone = Phone(this)
    phone.confirm()
    phone.at(3_000)
    val reply = phone.sign()
    assertEquals(listOf(3_000L), phone.sheets)
    assertEquals("signature", reply.await())
  }

  @Test
  fun `behind the permission dialog, the sheet waits for the person's answer`() = runTest {
    val phone = Phone(this)
    phone.confirm()
    phone.at(3_000)
    phone.goesAway()
    val reply = phone.sign()
    phone.at(7_999)
    assertEquals(emptyList<Long>(), phone.sheets)
    assertFalse(reply.isCompleted)
    phone.at(8_000)
    phone.comesBack()
    assertEquals(listOf(8_000L), phone.sheets)
    assertEquals("signature", reply.await())
  }

  @Test
  fun `behind the notification shade, the sheet shows once the shade closes`() = runTest {
    val phone = Phone(this)
    phone.confirm()
    phone.at(2_000)
    phone.goesAway()
    phone.at(3_000)
    val reply = phone.sign()
    phone.at(4_000)
    phone.comesBack()
    assertEquals(listOf(4_000L), phone.sheets)
    assertEquals("signature", reply.await())
  }

  @Test
  fun `the window runs out while the app is in the background`() = runTest {
    val phone = Phone(this)
    phone.confirm()
    phone.at(110_000)
    phone.goesAway()
    val reply = phone.sign()
    phone.at(119_999)
    assertFalse(reply.isCompleted)
    phone.at(120_000)
    assertEquals(REFUSED, reply.getCompleted())
    phone.at(130_000)
    phone.comesBack()
    assertEquals(emptyList<Long>(), phone.sheets)
  }

  @Test
  fun `with no approval, or after its window, the request is refused at once`() = runTest {
    val phone = Phone(this)
    phone.goesAway()
    assertEquals(REFUSED, phone.sign().getCompleted())
    phone.confirm()
    phone.at(121_000)
    assertEquals(REFUSED, phone.sign().getCompleted())
    assertEquals(121_000L, testScheduler.currentTime)
    assertEquals(emptyList<Long>(), phone.sheets)
  }

  @Test
  fun `a payment gets one signature, and a second request is refused at once while the first waits`() = runTest {
    val phone = Phone(this)
    phone.confirm()
    phone.at(3_000)
    phone.goesAway()
    val first = phone.sign()
    phone.at(5_000)
    assertEquals(REFUSED, phone.sign().getCompleted())
    phone.at(8_000)
    phone.comesBack()
    assertEquals(listOf(8_000L), phone.sheets)
    assertEquals("signature", first.await())
  }

  @Test
  fun `an answer with no signature leaves the payment its one signature`() = runTest {
    val phone = Phone(this)
    phone.confirm()
    phone.at(3_000)
    assertEquals("unavailable", phone.sign("unavailable").await())
    phone.at(4_000)
    assertEquals("signature", phone.sign().await())
    phone.at(5_000)
    assertEquals(REFUSED, phone.sign().getCompleted())
    assertEquals(listOf(3_000L, 4_000L), phone.sheets)
  }

  @Test
  fun `an answer with no signature after its request ended gives the next payment nothing back`() = runTest {
    val phone = Phone(this)
    val first = phone.confirm()
    val sheetCloses = CompletableDeferred<Unit>()
    val unavailable = phone.sign("unavailable") { sheetCloses.await() }
    first.complete(Unit)
    runCurrent()
    phone.confirm()
    val second = phone.sign()
    sheetCloses.complete(Unit)
    runCurrent()
    assertEquals("unavailable", unavailable.await())
    assertEquals("signature", second.await())
    assertEquals(REFUSED, phone.sign().await())
  }

  @Test
  fun `a request that ends while its signature waits shows no sheet`() = runTest {
    val phone = Phone(this)
    val payment = phone.confirm()
    phone.at(3_000)
    phone.goesAway()
    val reply = phone.sign()
    phone.at(6_000)
    payment.complete(Unit)
    phone.at(8_000)
    phone.comesBack()
    assertEquals(REFUSED, reply.await())
    assertEquals(emptyList<Long>(), phone.sheets)
  }

  @Test
  fun `a later payment's approval never lets an earlier wait through`() = runTest {
    val phone = Phone(this)
    val first = phone.confirm()
    phone.at(3_000)
    phone.goesAway()
    val earlier = phone.sign()
    phone.at(6_000)
    first.complete(Unit)
    phone.at(7_000)
    phone.confirm()
    phone.at(8_000)
    phone.comesBack()
    assertEquals(REFUSED, earlier.await())
    assertEquals(emptyList<Long>(), phone.sheets)
    assertEquals("signature", phone.sign().await())
    assertEquals(listOf(8_000L), phone.sheets)
  }
}
