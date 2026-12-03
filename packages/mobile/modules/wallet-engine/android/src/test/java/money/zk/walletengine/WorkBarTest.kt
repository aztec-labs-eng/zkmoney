package money.zk.walletengine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkBarTest {
  private val pace = listOf(StepPace(front = 10.0, away = 40.0, parts = 4), StepPace(front = 1.0, away = 2.0, parts = null))

  @Test
  fun eachStepIsAsLongAsItUsuallyTakesInFront() {
    val bar = WorkBar(2, pace)
    val (proving, sending) = bar.marks.zipWithNext { from, to -> to - from }
    assertEquals(10.0, proving.toDouble() / sending, 0.0)
  }

  @Test
  fun theCreepCoversMostOfAStepByItsUsualTimeAndNeverReachesTheNext() {
    val bar = WorkBar(2, pace)
    bar.show(0)
    repeat(10) { bar.creep(away = false) }
    val sending = bar.marks[1]
    assertTrue("90% of proving after 10 s: ${bar.progress}", bar.progress >= sending * 0.85)
    repeat(600) { bar.creep(away = false) }
    assertTrue(bar.progress < sending)
  }

  @Test
  fun theBarKeepsMovingForTenMinutesInEveryStep() {
    for (away in listOf(false, true)) {
      for (step in 0..1) {
        val bar = WorkBar(2, pace).apply { show(step) }
        repeat(600) {
          val before = bar.progress
          bar.creep(away)
          assertTrue("step $step, away $away, second $it", bar.progress > before)
        }
      }
    }
  }

  @Test
  fun waitingBeforeTheWorkLeavesMostOfTheStepForIt() {
    val bar = WorkBar(2, pace)
    bar.show(0, waiting = true)
    repeat(300) { bar.creep(away = false) }
    assertTrue("after a 5 minute wait: ${bar.progress}", bar.progress < bar.marks[1] / 2)
    bar.show(0)
    repeat(10) { bar.creep(away = false) }
    assertTrue("90% of proving after 10 s: ${bar.progress}", bar.progress >= bar.marks[1] * 0.85)
  }

  @Test
  fun awayTheCreepIsSlower() {
    val front = WorkBar(2, pace).apply { show(0); repeat(5) { creep(away = false) } }
    val away = WorkBar(2, pace).apply { show(0); repeat(5) { creep(away = true) } }
    assertTrue(away.progress < front.progress)
  }

  @Test
  fun eachProofStepMovesTheBarToItsShareOfTheStep() {
    val bar = WorkBar(2, pace)
    bar.show(0)
    repeat(2) { bar.provedPart() }
    assertEquals(bar.marks[1] * 2 / 5, bar.progress)
    repeat(9) { bar.provedPart() }
    assertEquals(bar.marks[1] * 4 / 5, bar.progress)
  }

  @Test
  fun theNextStepStartsAtItsMarkAndTheBarNeverMovesBack() {
    val bar = WorkBar(2, pace)
    bar.show(0)
    bar.show(1)
    val started = bar.progress
    assertEquals(bar.marks[1] + 1, started)
    bar.show(0)
    assertEquals(started, bar.progress)
    bar.fill()
    assertEquals(bar.length, bar.progress)
  }

  @Test
  fun withoutAPaceEveryStepIsAsLong() {
    val (first, second) = WorkBar(2, emptyList()).marks.zipWithNext { from, to -> to - from }
    assertEquals(first, second)
  }
}
