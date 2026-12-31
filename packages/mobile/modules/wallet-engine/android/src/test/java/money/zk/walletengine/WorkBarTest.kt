package money.zk.walletengine

import kotlin.math.pow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkBarTest {
  /** As the app draws a send that proves in 10 s in front and 40 s away, in 4 proof steps, and sends in 1 s. */
  private val plan = run {
    val share = { seconds: Double -> 1 - 0.1.pow(1 / seconds) }
    BarPlan(
      marks = listOf(0, 100_000, 110_000),
      steps = listOf(BarStep(share(10.0), share(40.0), 4), BarStep(share(1.0), share(2.0), null)),
      waitingEnd = 10_000,
      tail = 600,
    )
  }

  @Test
  fun theCreepCoversMostOfAStepByItsUsualTimeAndNeverReachesTheNext() {
    val bar = WorkBar(plan)
    bar.show(0)
    repeat(10) { bar.creep(away = false) }
    val sending = plan.marks[1]
    assertTrue("90% of proving after 10 s: ${bar.progress}", bar.progress >= sending * 0.85)
    repeat(600) { bar.creep(away = false) }
    assertTrue(bar.progress < sending)
  }

  @Test
  fun theBarKeepsMovingForTenMinutesInEveryStep() {
    for (away in listOf(false, true)) {
      for (step in 0..1) {
        val bar = WorkBar(plan).apply { show(step) }
        repeat(600) {
          val before = bar.progress
          bar.creep(away)
          assertTrue("step $step, away $away, second $it", bar.progress > before)
        }
      }
    }
  }

  @Test
  fun waitingBeforeTheWorkStopsAtItsEnd() {
    val bar = WorkBar(plan)
    bar.show(0, waiting = true)
    repeat(3600) { bar.creep(away = false) }
    assertEquals(plan.waitingEnd, bar.progress)
    bar.show(0)
    bar.creep(away = false)
    assertTrue(bar.progress > plan.waitingEnd)
  }

  @Test
  fun awayTheCreepIsSlower() {
    val front = WorkBar(plan).apply { show(0); repeat(5) { creep(away = false) } }
    val away = WorkBar(plan).apply { show(0); repeat(5) { creep(away = true) } }
    assertTrue(away.progress < front.progress)
  }

  @Test
  fun eachProofStepMovesTheBarToItsShareOfTheStep() {
    val bar = WorkBar(plan)
    bar.show(0)
    repeat(2) { bar.provedPart() }
    assertEquals(plan.marks[1] * 2 / 5, bar.progress)
    repeat(9) { bar.provedPart() }
    assertEquals(plan.marks[1] * 4 / 5, bar.progress)
  }

  @Test
  fun theNextStepStartsAtItsMarkAndTheBarNeverMovesBack() {
    val bar = WorkBar(plan)
    bar.show(0)
    bar.show(1)
    val started = bar.progress
    assertEquals(plan.marks[1] + 1, started)
    bar.show(0)
    assertEquals(started, bar.progress)
    bar.fill()
    assertEquals(bar.length, bar.progress)
  }

  @Test
  fun aBarWithNoStepsStaysEmpty() {
    val bar = WorkBar(BarPlan(listOf(0), emptyList(), 0, 0))
    bar.show(0)
    bar.creep(away = false)
    bar.provedPart()
    assertEquals(0, bar.progress)
  }
}
