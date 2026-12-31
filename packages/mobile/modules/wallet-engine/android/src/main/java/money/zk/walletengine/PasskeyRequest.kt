package money.zk.walletengine

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/**
 * What the app asks a passkey with, read from the `passkey.json` that the page's build writes
 * beside the page (internal-docs/mobile/README.md, "Signing in").
 */
internal class PasskeyRequest(
  val rpId: String,
  /** The wallet's two PRF salts, each named by the slot a passkey answers it in. */
  val prfFirstSalt: ByteArray,
  val prfSecondSalt: ByteArray,
) {
  companion object {
    private var read = false
    private var cached: PasskeyRequest? = null

    /** Null when the app was built without the page, or with a page whose file is not this shape. */
    @Synchronized
    fun bundled(context: Context): PasskeyRequest? {
      if (read) return cached
      read = true
      cached = try {
        val text = context.assets.open("${EnginePage.FOLDER}/passkey.json")
          .bufferedReader().use { it.readText() }
        val fields = JSONObject(text)
        PasskeyRequest(
          fields.getString("rpId"),
          bytes(fields.getJSONArray("prfFirstSalt")),
          bytes(fields.getJSONArray("prfSecondSalt")),
        )
      } catch (e: Exception) {
        if (WalletEngineModule.debuggable(context)) Log.w(TAG, "passkey.json: $e")
        null
      }
      return cached
    }

    private fun bytes(values: JSONArray) = ByteArray(values.length()) { i ->
      val value = values.getInt(i)
      require(value in 0..255) { "a salt holds $value, which is not a byte" }
      value.toByte()
    }
  }
}
