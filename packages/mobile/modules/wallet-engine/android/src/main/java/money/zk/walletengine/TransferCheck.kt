package money.zk.walletengine

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.PersistableBundle
import android.os.Process
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.io.File
import java.io.RandomAccessFile
import java.security.KeyStore
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.locks.ReentrantLock
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.concurrent.withLock
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.transfer_check.checkTransfers

/*
 * Background check for incoming transfers, claimable SIPA deposits, and released withdrawals on
 * Android without starting the WebView or the full PXE.
 *
 * The native Rust library in `packages/mobile/transfer-check` reads the sealed bundle exported by
 * the wallet page after its last sync, queries the node for each sender's next tags and L1 for
 * deposits and withdrawals, posts a notification for each new event, and writes back the advanced
 * bundle for the next run.
 */

internal const val TRANSFER_TAG = "WalletTransferCheck"

/**
 * JobScheduler service running in the isolated `:check` process (AndroidManifest.xml) so it skips
 * React Native initialization (plugins/withCheckProcess.js). A run that skips books nothing: the
 * app's next leave starts a new chain (`TransferCheck.schedule`).
 */
class TransferCheckJob : JobService() {
  private class ActiveRun(var job: Job? = null, var stopped: Boolean = false)

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
  private val activeRuns = mutableMapOf<Int, ActiveRun>()

  override fun onStartJob(params: JobParameters): Boolean {
    val id = params.jobId
    activeRuns.remove(id)?.let { prev ->
      prev.stopped = true
      prev.job?.cancel()
    }
    val entry = ActiveRun()
    activeRuns[id] = entry
    entry.job = scope.launch {
      try {
        run(params)
      } finally {
        if (activeRuns[id] === entry) activeRuns.remove(id)
        if (!entry.stopped) {
          jobFinished(params, false)
        }
      }
    }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    val id = params.jobId
    activeRuns.remove(id)?.let { entry ->
      entry.stopped = true
      entry.job?.cancel()
    }
    return !onScreen()
  }

  override fun onDestroy() {
    scope.cancel()
    super.onDestroy()
  }

  private suspend fun run(params: JobParameters) {
    if (onScreen()) {
      Log.i(TRANSFER_TAG, "[transfer-check] skipped: the app is on the screen")
      return
    }
    val started = SystemClock.elapsedRealtime()
    val checked = TransferCheck.run(applicationContext, started - Process.getStartElapsedRealtime())
    if (checked && !onScreen()) {
      TransferCheck.scheduleNext(applicationContext, SystemClock.elapsedRealtime() - started, params)
    }
  }

  /**
   * Whether the app shows an activity. A foreground service, such as a payment still proving, does
   * not count.
   */
  private fun onScreen() = getSystemService(ActivityManager::class.java).runningAppProcesses.orEmpty().any {
    it.processName == packageName &&
      (it.importance == RunningAppProcessInfo.IMPORTANCE_FOREGROUND ||
        it.importance == RunningAppProcessInfo.IMPORTANCE_VISIBLE)
  }
}

internal object TransferCheck {
  /**
   * Two alternating job ids: a running job books the next under the other id because JobScheduler
   * stops a running job if the same id is scheduled again.
   */
  private const val JOB_A = 0x5a4b5301
  private const val JOB_B = 0x5a4b5302
  /** Where Settings' "Check for payments" pace is kept, and the job extra that carries it. */
  private const val EVERY = "transferCheck.everyMinutes"
  private const val DEFAULT_EVERY_MINUTES = 60

  /** The kinds of event whose id is its entry's in Notifications, which a tap opens. */
  private val LISTED = setOf("request", "requestDeclined", "claimedPaid")

  private const val BUNDLE = "transfer-check-bundle"
  private const val SEEN_FILE = "transfer-check-seen"

  /** How often a run starts while the app stays away, in minutes, as Settings picked. Each run books the next. */
  fun every(context: Context): Int = walletPreferences(context).getInt(EVERY, DEFAULT_EVERY_MINUTES)

  /** Keeps Settings' choice. The app's next leave starts a chain at the new pace. */
  fun setEvery(context: Context, minutes: Int) {
    walletPreferences(context).edit().putInt(EVERY, minutes).apply()
  }

  /**
   * Starts a chain: books the first run one Settings interval later if a bundle is stored. A run
   * already booked at that pace stays, since it is due sooner, so visits to the app don't delay it.
   */
  fun schedule(context: Context) {
    if (!TransferCheckStore.hasBundle(context, BUNDLE)) return
    val scheduler = context.getSystemService(JobScheduler::class.java)
    val minutes = every(context)
    if (listOf(JOB_A, JOB_B).any { scheduler.getPendingJob(it)?.extras?.getInt(EVERY) == minutes }) return
    scheduler.cancel(JOB_B)
    enqueue(context, minutes * 60_000L, JOB_A, minutes)
  }

  /** Books the next run after `ran` took `ranMs` with the app still away. */
  fun scheduleNext(context: Context, ranMs: Long, ran: JobParameters) {
    val minutes = ran.extras.getInt(EVERY, DEFAULT_EVERY_MINUTES)
    enqueue(context, maxOf(0L, minutes * 60_000L - ranMs), if (ran.jobId == JOB_A) JOB_B else JOB_A, minutes)
  }

  /** Cancels any pending transfer-check jobs. */
  fun cancel(context: Context) {
    val scheduler = context.getSystemService(JobScheduler::class.java)
    scheduler.cancel(JOB_A)
    scheduler.cancel(JOB_B)
  }

  /** Starts a check chain if a bundle is stored and no check job is already scheduled. */
  fun scheduleIfIdle(context: Context) {
    val scheduler = context.getSystemService(JobScheduler::class.java)
    if (scheduler.getPendingJob(JOB_A) != null || scheduler.getPendingJob(JOB_B) != null) return
    schedule(context)
  }

  /**
   * Books a JobScheduler job with `NETWORK_TYPE_ANY`, which lifts Android's background network
   * restriction (`APP_BACKGROUND`) while the job runs. It stays booked across a restart of the phone.
   */
  private fun enqueue(context: Context, delayMs: Long, id: Int, everyMinutes: Int) {
    val job = JobInfo.Builder(id, ComponentName(context, TransferCheckJob::class.java))
      .setMinimumLatency(delayMs)
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .setPersisted(true)
      // The interval rides down the chain: the `:check` process can't read the app's preferences fresh.
      .setExtras(PersistableBundle().apply { putInt(EVERY, everyMinutes) })
      .build()
    context.getSystemService(JobScheduler::class.java).schedule(job)
    Log.i(TRANSFER_TAG, "[transfer-check] job scheduled in ${delayMs / 1000}s")
  }

  /** Keeps the bundle the page exported after a sync. It holds the account's address secret. */
  fun saveBundle(context: Context, bundle: String) {
    check(TransferCheckStore.save(context, bundle, BUNDLE)) { "the transfer-check bundle could not be saved" }
    Log.i(TRANSFER_TAG, "[foreground] bundle saved: ${JSONObject(bundle).getJSONArray("senders").length()} senders")
  }

  /** Cancels scheduled checks, deletes the sealed bundle and seen ids, and clears active notices. */
  fun deleteBundle(context: Context) {
    cancel(context)
    runCatching {
      TransferCheckStore.withLock(context, BUNDLE) {
        File(context.noBackupFilesDir, BUNDLE).delete()
        File(context.noBackupFilesDir, SEEN_FILE).delete()
        ActivityNotice.cancelAll(context)
      }
    }
  }

  private fun readSeen(context: Context): MutableSet<String> = runCatching {
    TransferCheckStore.withLock(context, BUNDLE) {
      val file = File(context.noBackupFilesDir, SEEN_FILE)
      if (!file.exists()) return@withLock mutableSetOf()
      val arr = JSONArray(file.readText())
      (0 until arr.length()).mapNotNull { arr.optString(it).takeIf(String::isNotEmpty) }.toMutableSet()
    }
  }.getOrElse { mutableSetOf() }

  private fun writeSeenLocked(context: Context, ids: Set<String>) {
    val target = File(context.noBackupFilesDir, SEEN_FILE)
    val temp = File.createTempFile(SEEN_FILE, ".new", context.noBackupFilesDir)
    var renamed = false
    try {
      temp.writeText(JSONArray(ids.toList()).toString())
      renamed = temp.renameTo(target)
    } finally {
      if (!renamed) temp.delete()
    }
  }

  /** Checks for new payments, deposits and withdrawals, and posts each. False when no bundle exists. */
  suspend fun run(app: Context, processAge: Long): Boolean {
    val started = SystemClock.elapsedRealtime()
    fun step(text: String) = Log.i(TRANSFER_TAG, "[transfer-check] $text at ${SystemClock.elapsedRealtime() - started} ms")
    step("job started, process up $processAge ms")
    val bundle = withContext(Dispatchers.IO) { TransferCheckStore.read(app, BUNDLE) }
    if (bundle == null) {
      step("skipped: no bundle; open the account in the app first")
      return false
    }
    val seen = withContext(Dispatchers.IO) { readSeen(app) }
    var keepScheduling = true
    val outcome = try {
      val result = JSONObject(withContext(Dispatchers.IO) { checkTransfers(bundle) })
      val events = result.getJSONArray("events")
      val kinds = (0 until events.length()).joinToString { events.getJSONObject(it).optString("kind") }
      step("check done: ${events.length()} events ($kinds) from ${JSONObject(bundle).getJSONArray("senders").length()} senders")
      result.optString("l1Error").takeIf { it.isNotEmpty() }?.let { step("L1 check failed: $it") }
      result.optString("requestsError").takeIf { it.isNotEmpty() }?.let { step("requests check failed: $it") }
      for (i in 0 until events.length()) {
        val event = events.getJSONObject(i)
        val id = event.getString("id")
        if (id in seen) continue
        // Hold the cross-process bundle lock across re-verification, notification post, and seen
        // persistence so sign-out cannot delete the bundle between the check and the post.
        val shown = withContext(Dispatchers.IO) {
          TransferCheckStore.withLock(app, BUNDLE) {
            val current = TransferCheckStore.read(app, BUNDLE)
            if (current != bundle) {
              keepScheduling = current != null
              return@withLock null
            }
            val posted = ActivityNotice.post(
              app,
              "${ActivityNotice.TAG_PREFIX}$id",
              event.getString("title"),
              event.getString("description"),
              System.currentTimeMillis(),
              id.takeIf { event.getString("kind") in LISTED },
            )
            seen.add(id)
            runCatching { writeSeenLocked(app, seen) }
            posted
          }
        }
        if (shown == null) break
        step(if (shown) "notification posted" else "notification not shown: the app's notifications are off")
      }
      // After the posts, so a run that stops before them finds the same events again. Under a
      // cross-process file lock so sign-out cannot delete the bundle between compare and write.
      withContext(Dispatchers.IO) {
        val updated = TransferCheckStore.replaceIfUnchanged(app, bundle, result.getJSONObject("bundle").toString(), BUNDLE)
        if (!updated && !TransferCheckStore.hasBundle(app, BUNDLE)) keepScheduling = false
      }
      "check finished"
    } catch (e: CancellationException) {
      step("stopped")
      throw e
    } catch (e: Exception) {
      "failed: ${e.message}"
    }
    step(outcome)
    return keepScheduling
  }
}

/**
 * Posts a notification for incoming wallet activity on its own alerting channel. The lock screen
 * shows only "New activity" unless the user allows private notification content.
 */
internal object ActivityNotice {
  private const val CHANNEL = "zkm-activity"
  const val TAG_PREFIX = "transfer-check:"

  /** Cancels any active transfer-check notifications so sign-out leaves no old-account alerts. */
  fun cancelAll(context: Context) {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    for (active in manager.activeNotifications) {
      if (active.tag?.startsWith(TAG_PREFIX) == true) {
        manager.cancel(active.tag, active.id)
      }
    }
  }

  /**
   * False when the person has not turned the app's notifications on. A tap opens the app, at `entry`
   * of its Notifications when there is one (`AlertInbox`).
   */
  @SuppressLint("MissingPermission")
  fun post(context: Context, id: String, title: String, text: String, ts: Long, entry: String?): Boolean {
    val notifications = NotificationManagerCompat.from(context)
    if (!notifications.areNotificationsEnabled()) return false
    notifications.createNotificationChannel(
      NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_DEFAULT)
        .setName("Activity")
        .build(),
    )
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      it.putExtra(AlertInbox.ENTRY, entry)
      // Android tells two pending intents apart by the request code, not by their extras.
      val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      PendingIntent.getActivity(context, entry.hashCode(), it, flags)
    }
    val hidden = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.wallet_engine_notification)
      .setContentTitle(context.applicationInfo.loadLabel(context.packageManager))
      .setContentText("New activity")
      .build()
    val notification = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.wallet_engine_notification)
      .setContentTitle(title)
      .setContentText(text)
      .setWhen(ts)
      .setShowWhen(true)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(hidden)
      .setContentIntent(open)
      .setAutoCancel(true)
      .build()
    notifications.notify(id, 0, notification)
    return true
  }
}

/**
 * Seals the transfer-check bundle with an AES-256-GCM key in AndroidKeyStore readable by both the
 * main process and `:check` while the phone is locked, stored in `noBackupFilesDir`.
 */
internal object TransferCheckStore {
  private const val KEY = "zkm-transfer-check-bundle"
  private const val IV_BYTES = 12
  private val threadLocks = ConcurrentHashMap<String, ReentrantLock>()

  fun hasBundle(context: Context, name: String): Boolean = file(context, name).exists()

  fun save(context: Context, payload: String, name: String): Boolean = runCatching {
    withLock(context, name) { writeLocked(context, payload, name) }
  }.onFailure { Log.w(TRANSFER_TAG, "could not save $name: ${it.message}") }.isSuccess

  fun read(context: Context, name: String): String? = runCatching {
    withLock(context, name) { readLocked(context, name) }
  }.getOrNull()

  /** Replaces `name` with `next` only if its current content still equals `expected`. */
  fun replaceIfUnchanged(context: Context, expected: String, next: String, name: String): Boolean =
    runCatching {
      withLock(context, name) {
        if (readLocked(context, name) != expected) return@withLock false
        writeLocked(context, next, name)
        true
      }
    }.onFailure { Log.w(TRANSFER_TAG, "could not update $name: ${it.message}") }.getOrDefault(false)

  /** Serializes file reads, writes and deletes across threads and across main/`:check` processes. */
  fun <T> withLock(context: Context, name: String, block: () -> T): T {
    val threadLock = threadLocks.computeIfAbsent(name) { ReentrantLock() }
    val reentrant = threadLock.isHeldByCurrentThread
    return threadLock.withLock {
      if (reentrant) return@withLock block()
      val lockFile = File(context.noBackupFilesDir, "$name.lock")
      RandomAccessFile(lockFile, "rw").use { raf ->
        raf.channel.lock().use { block() }
      }
    }
  }

  private fun writeLocked(context: Context, payload: String, name: String) {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
    val temp = File.createTempFile(name, ".new", context.noBackupFilesDir)
    var renamed = false
    try {
      temp.writeBytes(cipher.iv + cipher.doFinal(payload.toByteArray()))
      renamed = temp.renameTo(file(context, name))
      check(renamed) { "rename failed" }
    } finally {
      if (!renamed) temp.delete()
    }
  }

  private fun readLocked(context: Context, name: String): String? {
    val sealed = file(context, name).takeIf { it.exists() }?.readBytes() ?: return null
    val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
      init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, IV_BYTES))
    }
    return String(cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES))
  }

  private fun file(context: Context, name: String) = File(context.noBackupFilesDir, name)

  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(KEY, null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
      init(
        KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setKeySize(256)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .build(),
      )
    }.generateKey()
  }
}
