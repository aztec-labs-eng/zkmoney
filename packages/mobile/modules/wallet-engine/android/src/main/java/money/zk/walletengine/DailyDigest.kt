package money.zk.walletengine

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.util.Log
import java.io.File
import java.time.Duration
import java.time.LocalTime
import java.time.ZonedDateTime
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import uniffi.transfer_check.dailyDigest

/*
 * The daily digest: one notification each morning with how many payments reached and left the
 * account in the last day and what Savings earned, from the transfer-check bundle. It is a job of
 * its own, apart from the transfer check: Settings turns it on and off alone, and it runs whether
 * or not the app was open that day.
 */

private const val DIGEST_TAG = "WalletDailyDigest"

/**
 * JobScheduler service in the `:check` process (AndroidManifest.xml), which skips React Native
 * startup. Each run books the next morning's under the other job id, as long as the bundle and
 * the switch are there, so sign-out ends the chain.
 */
class DailyDigestJob : JobService() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
  private var run: Job? = null
  private var stopped = false

  override fun onStartJob(params: JobParameters): Boolean {
    stopped = false
    run = scope.launch {
      try {
        DailyDigest.run(applicationContext)
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        // As TransferCheck's run: a failure must not crash the `:check` process.
        Log.w(DIGEST_TAG, "[digest] failed: ${e.message}")
      } finally {
        // A stopped run books nothing: JobScheduler runs it again, unless the stop was a cancel.
        if (!stopped) {
          DailyDigest.bookNext(applicationContext, params.jobId)
          jobFinished(params, false)
        }
      }
    }
    return true
  }

  /** Asks for the run again, after a lost network or the like. A cancel ignores the answer. */
  override fun onStopJob(params: JobParameters): Boolean {
    stopped = true
    run?.cancel()
    return true
  }

  override fun onDestroy() {
    scope.cancel()
    super.onDestroy()
  }
}

internal object DailyDigest {
  /** Two alternating ids: JobScheduler stops a running job if the same id is booked again. */
  private const val JOB_A = 0x5a4b5303
  private const val JOB_B = 0x5a4b5304
  /** Present while Settings' switch is off. A file, not a preference, so `:check` reads it fresh. */
  private const val OFF_FILE = "daily-digest-off"
  /** When the last digest ran, in ms since 1970: the next one counts only what came after. */
  private const val LAST_FILE = "daily-digest-last"
  /** When the digest is due each day, on the phone's clock. */
  private val DUE: LocalTime = LocalTime.of(8, 0)

  fun on(context: Context): Boolean = !File(context.noBackupFilesDir, OFF_FILE).exists()

  /** Keeps Settings' switch, and books or cancels the digest to match. */
  fun setOn(context: Context, on: Boolean) {
    val off = File(context.noBackupFilesDir, OFF_FILE)
    if (on) {
      off.delete()
      schedule(context)
    } else {
      off.createNewFile()
      cancel(context)
    }
  }

  /** Books the next morning's digest if it is on, a bundle is stored and none is booked. */
  fun schedule(context: Context) {
    if (!on(context)) return
    val scheduler = context.getSystemService(JobScheduler::class.java)
    if (scheduler.getPendingJob(JOB_A) != null || scheduler.getPendingJob(JOB_B) != null) return
    if (TransferCheckStore.hasBundle(context, TransferCheck.BUNDLE)) book(context, JOB_A, ahead = 0)
  }

  /** Books the morning after the run `ran` under the other id, unless the switch or the bundle went. */
  fun bookNext(context: Context, ran: Int) {
    if (!on(context) || !TransferCheckStore.hasBundle(context, TransferCheck.BUNDLE)) return
    // Half a day ahead, so a run the phone held back past midnight is not followed by another an
    // hour later.
    book(context, if (ran == JOB_A) JOB_B else JOB_A, ahead = 12)
  }

  /** Cancels the booked digest, at sign-out (TransferCheck.deleteBundle) or from Settings. */
  fun cancel(context: Context) {
    val scheduler = context.getSystemService(JobScheduler::class.java)
    scheduler.cancel(JOB_A)
    scheduler.cancel(JOB_B)
  }

  /**
   * A one-off job at the next `DUE`, or the one after when the next is no more than `ahead` hours
   * away, with any network. It stays booked across a restart.
   */
  private fun book(context: Context, id: Int, ahead: Long) {
    val now = ZonedDateTime.now()
    var due = now.with(DUE)
    if (!due.isAfter(now.plusHours(ahead))) due = due.plusDays(1)
    val delay = Duration.between(now, due).toMillis()
    val job = JobInfo.Builder(id, ComponentName(context, DailyDigestJob::class.java))
      .setMinimumLatency(delay)
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .setPersisted(true)
      .build()
    context.getSystemService(JobScheduler::class.java).schedule(job)
    Log.i(DIGEST_TAG, "[digest] job scheduled in ${delay / 1000}s")
  }

  /** Posts the last day's digest, when there is something to tell and the switch is on. */
  suspend fun run(app: Context) {
    // A cancel can lose a race with a booking: the switch's file has the last word.
    if (!on(app)) {
      Log.i(DIGEST_TAG, "[digest] skipped: switched off")
      return
    }
    val bundle = withContext(Dispatchers.IO) { TransferCheckStore.read(app, TransferCheck.BUNDLE) }
    if (bundle == null) {
      Log.i(DIGEST_TAG, "[digest] skipped: no bundle")
      return
    }
    val now = System.currentTimeMillis()
    val last = File(app.noBackupFilesDir, LAST_FILE)
    val since = runCatching { last.readText().toLong() }.getOrDefault(0L)
    val digest = runCatching {
      JSONObject(withContext(Dispatchers.IO) { dailyDigest(bundle, since.toULong(), now.toULong()) })
    }.getOrElse {
      Log.w(DIGEST_TAG, "[digest] failed: ${it.message}")
      return
    }
    runCatching { last.writeText(now.toString()) }
    if (!digest.has("title")) {
      Log.i(DIGEST_TAG, "[digest] nothing to tell")
      return
    }
    // Under the bundle's lock, and only while the bundle is still the same account's, so a
    // sign-out during the L1 reads leaves no summary of the account behind. A check run may have
    // moved the bundle on meanwhile. The transfer check's prefix lets sign-out clear the summary
    // with the rest (ActivityNotice.cancelAll).
    val account = JSONObject(bundle).optString("recipient")
    val shown = withContext(Dispatchers.IO) {
      TransferCheckStore.withLock(app, TransferCheck.BUNDLE) {
        val current = TransferCheckStore.read(app, TransferCheck.BUNDLE)
        if (current == null || JSONObject(current).optString("recipient") != account) return@withLock null
        ActivityNotice.post(
          app,
          "${ActivityNotice.TAG_PREFIX}daily-digest",
          digest.getString("title"),
          digest.getString("description"),
          now,
        )
      }
    }
    Log.i(
      DIGEST_TAG,
      when (shown) {
        null -> "[digest] skipped: signed out"
        true -> "[digest] posted"
        false -> "[digest] not shown: the app's notifications are off"
      },
    )
  }
}
