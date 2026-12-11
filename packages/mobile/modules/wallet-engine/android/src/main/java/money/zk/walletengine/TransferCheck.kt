package money.zk.walletengine

import android.content.Context
import android.util.Log
import java.io.File
import java.math.BigDecimal
import java.math.BigInteger
import java.math.RoundingMode
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.transfer_check.checkTransfers

/*
 * TEST ONLY (branch test/transfer-check-android, never merged). The background job's second mode:
 * no page and no PXE. The Rust library in experiments/transfer-check reads the check bundle the
 * app's page exported after its last sync, asks the node for the bundle's tags, and returns the new
 * Transfer events, which the job posts as notifications.
 *
 * The mode is on while `adb shell setprop log.tag.WalletTransferCheck DEBUG` holds, until the phone
 * restarts. Both modes log their steps: `adb logcat -s WalletEngineSync:I WalletTransferCheck:I`.
 */

internal const val TRANSFER_TAG = "WalletTransferCheck"

internal object TransferCheck {
  // ponytail: copies of wallet-features' `dollars` (notificationText.ts) and `truncateMiddle`, for
  // this test only. A shipped version takes the words from the page, as the full sync does.
  private fun dollars(atomic: BigInteger, decimals: Int): String {
    val unit = BigInteger.TEN.pow(decimals)
    return if (atomic.mod(unit).signum() == 0) "$${atomic / unit}"
    else "$" + BigDecimal(atomic, decimals).setScale(2, RoundingMode.HALF_UP).toPlainString()
  }

  private fun truncateMiddle(text: String, max: Int): String {
    if (text.length <= max) return text
    val shown = max - 3
    return text.take((shown + 1) / 2) + "..." + text.takeLast(shown / 2)
  }

  /** The event ids, `<txHash>:<tagIndex>`, a run already posted. */
  private const val SEEN = "transferCheckTest.seen"

  /** Whether the job runs this mode in place of the page's full sync. */
  fun selected() = Log.isLoggable(TRANSFER_TAG, Log.DEBUG)

  suspend fun run(app: Context, processAge: Long) {
    val timer = SyncTimer("transfer-check", TRANSFER_TAG)
    timer.log("job started, process up $processAge ms")
    val bundle = TransferCheckBundle.read(app) ?: run {
      timer.log("skipped: no bundle; open the account in the app first")
      return
    }
    // A bundle from an older page has no words for the notice. Checking with it would mark the
    // payments it finds as seen with none posted.
    if (!JSONObject(bundle).has("notice")) {
      timer.log("skipped: the bundle is from an older page; open the account in the app first")
      return
    }
    // Not walletPreferences: the app's main process holds that file in memory, and its next write
    // would undo this process's.
    val prefs = app.getSharedPreferences("money.zk.walletengine.check", Context.MODE_PRIVATE)
    val seen = prefs.getStringSet(SEEN, null)?.toMutableSet() ?: mutableSetOf()
    val outcome = try {
      val found = withContext(Dispatchers.IO) { checkTransfers(bundle, JSONArray(seen).toString()) }
      val events = JSONArray(found)
      val meta = JSONObject(bundle)
      timer.log("check done: ${events.length()} new Transfer events from ${meta.optJSONArray("tags")?.length()} tags")
      for (i in 0 until events.length()) {
        val event = events.getJSONObject(i)
        val id = event.getString("id")
        seen.add(id)
        prefs.edit().putStringSet(SEEN, seen.toSet()).apply()
        // The bell's words for a received transfer, as the page left them. The sender is its contact
        // tag, else the tag it claims in the transfer, unchecked, else its cut address.
        val notice = meta.getJSONObject("notice")
        val from = event.getString("from").lowercase()
        val name = meta.optJSONObject("names")?.optString(from)?.ifEmpty { null }
          ?: event.optString("senderTag").takeIf { !event.isNull("senderTag") && it.isNotEmpty() }
          ?: truncateMiddle(from, 15)
        val description = notice.getString("description")
          .replace("{amount}", dollars(BigInteger(event.getString("amount")), meta.optInt("decimals", 18)))
          .replace("{from}", name)
        val shown = ActivityNotice.post(app, "transfer-check:$id", notice.getString("title"), description, System.currentTimeMillis())
        timer.log(if (shown) "notification posted" else "notification not shown: the app's notifications are off")
      }
      "check finished"
    } catch (e: Exception) {
      "failed: ${e.message}"
    }
    timer.log(outcome)
  }
}

/**
 * The check bundle, which holds the account's address secret, sealed with the page's store key
 * (StoreKey.kt), which the job reads while the phone is locked.
 */
internal object TransferCheckBundle {
  private const val FILE = "transfer-check-bundle"
  private const val IV_BYTES = 12

  fun save(context: Context, storeKey: String, bundle: String) {
    val iv = ByteArray(IV_BYTES).also(SecureRandom()::nextBytes)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key(storeKey), GCMParameterSpec(128, iv))
    file(context).writeBytes(iv + cipher.doFinal(bundle.toByteArray()))
    Log.i(TRANSFER_TAG, "[foreground] bundle saved: ${JSONObject(bundle).optJSONArray("tags")?.length()} tags")
  }

  /** The bundle, or null when there is none, or the store key that sealed it is gone. */
  fun read(context: Context): String? = runCatching {
    val sealed = file(context).takeIf { it.exists() }?.readBytes() ?: return null
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(StoreKey(context).read()), GCMParameterSpec(128, sealed, 0, IV_BYTES))
    String(cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES))
  }.getOrNull()

  fun delete(context: Context) {
    file(context).delete()
  }

  private fun key(hex: String) =
    SecretKeySpec(ByteArray(hex.length / 2) { hex.substring(2 * it, 2 * it + 2).toInt(16).toByte() }, "AES")

  private fun file(context: Context) = File(context.noBackupFilesDir, FILE)
}
