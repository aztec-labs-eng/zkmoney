package money.zk.walletengine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** When the launch screen gives way (internal-docs/mobile/README.md, "Launch screen"). The same on iOS (`LaunchHoldTests.swift`). */
class LaunchHoldTest {
  /** The timeouts scheduled, with their delays, run by the test. */
  private val timeouts = mutableListOf<Pair<Long, () -> Unit>>()
  private val launches = LaunchHold { ms, run -> timeouts += ms to run }

  @Test
  fun aLaunchHoldsUntilTheFirstFrame() {
    launches.hold()
    assertTrue(launches.held)
    launches.release()
    assertFalse(launches.held)
  }

  @Test
  fun aLaunchWithNoFirstFrameEndsAfterItsTimeout() {
    launches.hold()
    val (ms, run) = timeouts.single()
    assertEquals(LaunchHold.SAFETY_MS, ms)
    run()
    assertFalse(launches.held)
  }

  @Test
  fun aWarmStartHoldsAgain() {
    launches.hold()
    launches.release()
    launches.hold()
    assertTrue(launches.held)
  }

  @Test
  fun anEarlierStartsTimeoutLeavesALaterHold() {
    launches.hold()
    launches.release()
    launches.hold()
    timeouts.first().second()
    assertTrue(launches.held)
    timeouts.last().second()
    assertFalse(launches.held)
  }
}
