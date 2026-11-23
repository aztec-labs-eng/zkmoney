package money.zk.walletengine

import org.json.JSONArray
import org.json.JSONObject

/**
 * What the app asks a passkey with, which the engine gives when it starts (docs/mobile/README.md,
 * "Signing in").
 */
internal class PasskeyRequest(
  val rpId: String,
  /** The wallet's two PRF salts, each named by the slot a passkey answers it in. */
  val prfFirstSalt: ByteArray,
  val prfSecondSalt: ByteArray,
) {
  companion object {
    /** The engine's, which `configure` sets when it starts. No passkey sheet opens before. */
    @Volatile var bundled: PasskeyRequest? = null

    /** The request `text`, a `passkey.json`, holds. */
    fun parse(text: String): PasskeyRequest {
      val fields = JSONObject(text)
      return PasskeyRequest(
        fields.getString("rpId"),
        bytes(fields.getJSONArray("prfFirstSalt")),
        bytes(fields.getJSONArray("prfSecondSalt")),
      )
    }

    private fun bytes(values: JSONArray) = ByteArray(values.length()) { i ->
      val value = values.getInt(i)
      require(value in 0..255) { "a salt holds $value, which is not a byte" }
      value.toByte()
    }
  }
}
