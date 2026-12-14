package money.zk.walletengine

import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo
import android.content.Context
import android.os.Process
import android.os.SystemClock
import android.util.Log
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.transfer_check.checkTransfers

/*
 * TEST ONLY (branch test/transfer-check-android, never merged). The background job's second mode:
 * no page and no PXE. The Rust library in experiments/transfer-check reads the check bundle the
 * app's page exported after its last sync, asks the node for each sender's next tags and L1 for the
 * account's deposits and withdrawals, and returns what is new in the bell's words, which the job
 * posts as notifications.
 * It also returns the bundle moved past them, which the job keeps for its next run until the page
 * exports a new one.
 *
 * The mode is on while `adb shell setprop log.tag.WalletTransferCheck DEBUG` holds, until the phone
 * restarts. Both modes log their steps: `adb logcat -s WalletEngineSync:I WalletTransferCheck:I`.
 */

internal const val TRANSFER_TAG = "WalletTransferCheck"

/**
 * Transfer-check mode's job, in its own process (`:check` in AndroidManifest.xml). It opens no page,
 * so the app's page in the tray doesn't stop it. A run that skips books nothing: the app's next
 * leave starts a new chain (`BackgroundSync.schedule`).
 */
internal class TransferCheckJob : BackgroundSyncJob() {
  override fun shouldReschedule(): Boolean = !onScreen()

  override suspend fun run(jobId: Int) {
    if (onScreen()) {
      Log.i(TRANSFER_TAG, "[transfer-check] skipped: the app is on the screen")
      return
    }
    val started = SystemClock.elapsedRealtime()
    val checked = TransferCheck.run(applicationContext, started - Process.getStartElapsedRealtime())
    if (checked && !onScreen()) {
      BackgroundSync.scheduleNext(applicationContext, SystemClock.elapsedRealtime() - started, jobId)
    }
  }

  /**
   * Whether the app shows an activity: `appAway` can't tell from this process. A foreground service,
   * such as a payment still proving, doesn't count.
   */
  private fun onScreen() = getSystemService(ActivityManager::class.java).runningAppProcesses.orEmpty().any {
    it.processName == packageName &&
      (it.importance == RunningAppProcessInfo.IMPORTANCE_FOREGROUND ||
        it.importance == RunningAppProcessInfo.IMPORTANCE_VISIBLE)
  }
}

internal object TransferCheck {
  /** The check bundle's file, sealed as `BackgroundRecord` seals its record. */
  private const val BUNDLE = "transfer-check-bundle"
  /**
   * The ids of the events a run already posted, kept in `noBackupFilesDir` under the same lock
   * protocol so both processes share it safely and sign-out deletes it cleanly.
   */
  private const val SEEN_FILE = "transfer-check-seen"

  /** Whether the job runs this mode in place of the page's full sync. */
  fun selected() = Log.isLoggable(TRANSFER_TAG, Log.DEBUG)

  /** Keeps the bundle the page exported after a sync. It holds the account's address secret. */
  fun saveBundle(context: Context, bundle: String) {
    check(BackgroundRecord.save(context, bundle, BUNDLE)) { "the transfer-check bundle could not be saved" }
    Log.i(TRANSFER_TAG, "[foreground] bundle saved: ${JSONObject(bundle).getJSONArray("senders").length()} senders")
  }

  fun deleteBundle(context: Context) {
    runCatching {
      BackgroundRecord.withLock(context, BUNDLE) {
        File(context.noBackupFilesDir, BUNDLE).delete()
        File(context.noBackupFilesDir, SEEN_FILE).delete()
      }
    }
  }

  private fun readSeen(context: Context): MutableSet<String> = runCatching {
    BackgroundRecord.withLock(context, BUNDLE) {
      val file = File(context.noBackupFilesDir, SEEN_FILE)
      if (!file.exists()) return@withLock mutableSetOf()
      val arr = JSONArray(file.readText())
      (0 until arr.length()).mapNotNull { arr.optString(it).takeIf(String::isNotEmpty) }.toMutableSet()
    }
  }.getOrElse { mutableSetOf() }

  private fun writeSeenIfUnchanged(context: Context, expectedBundle: String, ids: Set<String>): Boolean =
    runCatching {
      BackgroundRecord.withLock(context, BUNDLE) {
        if (BackgroundRecord.read(context, BUNDLE) != expectedBundle) return@withLock false
        val target = File(context.noBackupFilesDir, SEEN_FILE)
        val temp = File.createTempFile(SEEN_FILE, ".new", context.noBackupFilesDir)
        var renamed = false
        try {
          temp.writeText(JSONArray(ids.toList()).toString())
          renamed = temp.renameTo(target)
        } finally {
          if (!renamed) temp.delete()
        }
        true
      }
    }.getOrDefault(false)

  /** Checks for new payments, deposits and withdrawals, and posts each. False when there is no bundle to check with. */
  suspend fun run(app: Context, processAge: Long): Boolean {
    val timer = SyncTimer("transfer-check", TRANSFER_TAG)
    timer.log("job started, process up $processAge ms")
    val bundle = withContext(Dispatchers.IO) { BackgroundRecord.read(app, BUNDLE) }
    if (bundle == null) {
      timer.log("skipped: no bundle; open the account in the app first")
      return false
    }
    val seen = withContext(Dispatchers.IO) { readSeen(app) }
    var keepScheduling = true
    val outcome = try {
      val result = JSONObject(withContext(Dispatchers.IO) { checkTransfers(bundle) })
      val events = result.getJSONArray("events")
      val kinds = (0 until events.length()).joinToString { events.getJSONObject(it).optString("kind") }
      timer.log("check done: ${events.length()} events ($kinds) from ${JSONObject(bundle).getJSONArray("senders").length()} senders")
      result.optString("l1Error").takeIf { it.isNotEmpty() }?.let { timer.log("L1 check failed: $it") }
      for (i in 0 until events.length()) {
        // Sign-out or account switch deletes or replaces the bundle while the RPC is in flight.
        val current = withContext(Dispatchers.IO) { BackgroundRecord.read(app, BUNDLE) }
        if (current != bundle) {
          keepScheduling = current != null
          break
        }
        val event = events.getJSONObject(i)
        val id = event.getString("id")
        if (id in seen) continue
        val shown = ActivityNotice.post(
          app, "transfer-check:$id", event.getString("title"), event.getString("description"), System.currentTimeMillis())
        seen.add(id)
        val stillUnchanged = withContext(Dispatchers.IO) { writeSeenIfUnchanged(app, bundle, seen) }
        timer.log(if (shown) "notification posted" else "notification not shown: the app's notifications are off")
        if (!stillUnchanged) {
          keepScheduling = withContext(Dispatchers.IO) { BackgroundRecord.read(app, BUNDLE) != null }
          break
        }
      }
      // After the posts, so a run that stops before them finds the same events again. Under a
      // cross-process file lock so sign-out cannot delete the bundle between compare and write.
      withContext(Dispatchers.IO) {
        val updated = BackgroundRecord.replaceIfUnchanged(app, bundle, result.getJSONObject("bundle").toString(), BUNDLE)
        if (!updated && BackgroundRecord.read(app, BUNDLE) == null) keepScheduling = false
      }
      "check finished"
    } catch (e: CancellationException) {
      timer.log("stopped")
      throw e
    } catch (e: Exception) {
      "failed: ${e.message}"
    }
    timer.log(outcome)
    return keepScheduling
  }
}
