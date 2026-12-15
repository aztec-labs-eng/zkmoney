package money.zk.screenoff

import android.app.ActivityManager
import android.content.Context
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.time.LocalTime
import java.util.concurrent.atomic.LongAdder

/**
 * One run: a CPU load on every core, which stands in for a proof, and a log line every 5 seconds.
 * Each line says how long the phone slept, how late the process ran and how fast the load went, so
 * the log shows what keeps a proof running once the app is away.
 */
object Probe {
  /** none, a wake lock, the wallet's short service once the app leaves, or both. */
  val MODES = listOf("none", "lock", "service", "both")
  private const val TAG = "ScreenOffProbe"
  private const val TICK_MS = 5_000L
  /** A gap past this counts as sleep, or as lateness: a frozen or starved process. */
  private const val SLACK_MS = 1_000L
  /** Longer than any run, so a run never sees it expire. */
  private const val LOCK_MS = 15 * 60 * 1000L

  /** Whether the app is away: its activity stopped, as when the screen turns off or it leaves. */
  @Volatile var away = false
  /** Whether the run starts the short service once the app leaves, as the wallet does. */
  @Volatile var wantsService = false
    private set
  private var mode: String? = null
  private var lock: PowerManager.WakeLock? = null
  @Volatile private var running = false
  private var threads = emptyList<Thread>()
  private var stats = Stats()
  private val units = LongAdder()

  fun start(context: Context, next: String) {
    stop(context)
    val app = context.applicationContext
    mode = next
    wantsService = next == "service" || next == "both"
    if (next == "lock" || next == "both") {
      lock = app.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zkm:probe")
        .apply { acquire(LOCK_MS) }
    }
    stats = Stats()
    units.reset()
    running = true
    val cores = Runtime.getRuntime().availableProcessors()
    write(app, "start mode=$next cores=$cores")
    threads = List(cores) { Thread(::load, "load-$it") } + Thread({ tick(app) }, "tick")
    threads.forEach(Thread::start)
  }

  /** Ends the run, if one runs, and returns its summary. */
  fun stop(context: Context): String? {
    if (!running) return null
    running = false
    threads.forEach(Thread::interrupt)
    lock?.let { if (it.isHeld) it.release() }
    lock = null
    wantsService = false
    KeepService.stop(context)
    return stats.summary(mode).also { write(context, it) }
  }

  @Synchronized
  fun write(context: Context, line: String) {
    Log.i(TAG, line)
    File(context.applicationContext.filesDir, "probe.log").appendText("${LocalTime.now().withNano(0)} $line\n")
  }

  private fun load() {
    var x = System.nanoTime()
    while (running) {
      repeat(1_000_000) {
        x = x * 6364136223846793005L + 1442695040888963407L
        x = x xor (x ushr 29)
      }
      if (x == 42L) Log.v(TAG, "unlikely") // keeps the loop from being optimized away
      units.increment()
    }
  }

  private fun tick(context: Context) {
    val power = context.getSystemService(PowerManager::class.java)
    val start = SystemClock.elapsedRealtime()
    var elapsed = start
    var uptime = SystemClock.uptimeMillis()
    var done = 0L
    var wasAway = away
    while (running) {
      try {
        Thread.sleep(TICK_MS)
      } catch (e: InterruptedException) {
        return
      }
      val nowElapsed = SystemClock.elapsedRealtime()
      val nowUptime = SystemClock.uptimeMillis()
      val nowDone = units.sum()
      // Uptime stops while the phone sleeps. A frozen process wakes late with uptime gone by.
      val awake = nowUptime - uptime
      val slept = nowElapsed - elapsed - awake
      val late = awake - TICK_MS
      stats.add(wasAway, nowElapsed - start, nowElapsed - elapsed, awake, slept, late, nowDone - done)
      wasAway = away
      write(
        context,
        "t=${(nowElapsed - start) / 1000}s away=$wasAway screen=${if (power.isInteractive) "on" else "off"} slept=${slept}ms " +
          "late=${late}ms rate=${(nowDone - done) * 1000 / awake}/s importance=${importance()} " +
          "cpuset=${cpuset()} lock=${lock?.isHeld ?: "none"}",
      )
      elapsed = nowElapsed
      uptime = nowUptime
      done = nowDone
    }
  }

  /** 100 in front, 125 for a foreground service, 325 in front with the screen off, 400 cached. */
  private fun importance() =
    ActivityManager.RunningAppProcessInfo().also(ActivityManager::getMyMemoryState).importance

  /** Which cores Android lets the process use: top-app, foreground, background or restricted. */
  private fun cpuset() = runCatching { File("/proc/self/cpuset").readText().trim() }.getOrDefault("?")

  /** Each 5-second span counts toward where the app was at its start: in front or away. */
  private class Stats {
    var awayMs = 0L
    var sleptMs = 0L
    var lateMs = 0L
    var awayUnits = 0L
    var frontAwakeMs = 0L
    var frontUnits = 0L
    var awayAt = -1L
    var firstSleepAt = -1L

    fun add(away: Boolean, at: Long, span: Long, awake: Long, slept: Long, late: Long, done: Long) {
      if (!away) {
        frontAwakeMs += awake
        frontUnits += done
        return
      }
      if (awayAt < 0) awayAt = at - span
      awayMs += span
      awayUnits += done
      if (slept > SLACK_MS) {
        sleptMs += slept
        if (firstSleepAt < 0) firstSleepAt = at - awayAt
      }
      if (late > SLACK_MS) lateMs += late
    }

    fun summary(mode: String?): String {
      val frontRate = frontUnits * 1000.0 / frontAwakeMs.coerceAtLeast(1)
      val share = awayUnits / (frontRate * awayMs / 1000).coerceAtLeast(1.0)
      val firstSleep = if (firstSleepAt < 0) "never" else "${firstSleepAt / 1000}s"
      return "summary mode=$mode away=${awayMs / 1000}s slept=${sleptMs / 1000}s " +
        "late=${lateMs / 1000}s firstSleep=$firstSleep awayWork=${(share * 100).toInt()}% of the pace in front"
    }
  }
}
