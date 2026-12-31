package money.zk.walletengine

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.os.Build
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONArray
import org.json.JSONObject

internal val passkeyStandIn: PasskeyStandIn? = SoftwarePasskeys

/**
 * P-256 keys in the app's own storage that stand in for passkeys, so a sandbox build signs up, logs
 * in and pays on an emulator: Android gives an app no passkey of `localhost`
 * (internal-docs/mobile/android.md, "A software passkey"). They rest in the clear, so they compile
 * only into a debug build, and answer only a `localhost` page on the sandbox, on an emulator.
 * `test/release.test.ts` holds the app to that.
 */
internal object SoftwarePasskeys : PasskeyStandIn {
  private const val STORE = "software-passkeys"

  override fun serves(rpId: String?): Boolean =
    rpId == "localhost" && Build.HARDWARE in setOf("ranchu", "goldfish")

  override suspend fun answers(rpId: String): Boolean {
    if (!serves(rpId)) return false
    val host = WalletEngineModule.started()
    host.untilLoaded()
    return JSONObject(host.state ?: "{}").optString("network") == "sandbox"
  }

  override suspend fun create(options: JSONObject, activity: Activity): String? {
    val user = options.getJSONObject("user")
    val name = user.getString("name")
    pick("Create a software passkey?", listOf("Create @$name"), activity) ?: return null
    val pair = KeyPairGenerator.getInstance("EC")
      .apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val id = random(20)
    val passkey = JSONObject()
      .put("id", id.base64url())
      .put("key", pair.private.encoded.base64url())
      .put("prfSeed", random(32).base64url())
      .put("userName", name)
      .put("userHandle", user.getString("id"))
    val kept = JSONArray(kept(activity) + passkey).toString()
    store(activity).edit().putString(STORE, kept).apply()
    val rpId = options.getJSONObject("rp").getString("id")
    val response = JSONObject()
      .put("attestationObject", attestation(pair.public as ECPublicKey, id, rpId).base64url())
      .put("clientDataJSON", clientData("webauthn.create", options).base64url())
    return answer(passkey, response, options)
  }

  override suspend fun get(options: JSONObject, activity: Activity): String? {
    val allowed = options.optJSONArray("allowCredentials")?.getJSONObject(0)?.getString("id")
    val offered = kept(activity).filter { allowed == null || it.getString("id") == allowed }
    // A sign-in reads the PRF, and a payment does not.
    val title =
      if (options.has("extensions")) "Log in with a software passkey"
      else "Approve with a software passkey"
    val picked = pick(title, offered.map { "@${it.getString("userName")}" }, activity) ?: return null
    val passkey = offered[picked]
    val data = authenticatorData(options.getString("rpId"), null)
    val client = clientData("webauthn.get", options)
    val key = KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(passkey.bytes("key")))
    val signature = Signature.getInstance("SHA256withECDSA").run {
      initSign(key)
      update(data + sha256(client))
      sign()
    }
    val response = JSONObject()
      .put("authenticatorData", data.base64url())
      .put("clientDataJSON", client.base64url())
      .put("signature", signature.base64url())
      .put("userHandle", passkey.getString("userHandle"))
    return answer(passkey, response, options)
  }

  private fun store(context: Context) = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)

  /** Every software passkey on this emulator, the first made first. */
  private fun kept(context: Context): List<JSONObject> {
    val items = JSONArray(store(context).getString(STORE, null) ?: "[]")
    return (0 until items.length()).map(items::getJSONObject)
  }

  /** The choice the tester tapped, or null for Cancel, as when the person closes the passkey sheet. */
  private suspend fun pick(title: String, choices: List<String>, activity: Activity): Int? =
    suspendCancellableCoroutine { picked ->
      val dialog = AlertDialog.Builder(activity)
        .setTitle(title)
        .setNegativeButton("Cancel", null)
        .setOnDismissListener { if (picked.isActive) picked.resume(null) }
      if (choices.isEmpty()) dialog.setMessage("This emulator holds none.")
      else dialog.setItems(choices.toTypedArray()) { _, index -> picked.resume(index) }
      dialog.show()
    }

  /** WebAuthn's JSON around `response`, with the PRF outputs when `options` asks for them. */
  private fun answer(passkey: JSONObject, response: JSONObject, options: JSONObject): String {
    val results = JSONObject()
    options.optJSONObject("extensions")?.getJSONObject("prf")?.getJSONObject("eval")?.let { salts ->
      // The same two outputs for the wallet's salts each time, which derive the account's keys.
      val mac = Mac.getInstance("HmacSHA256")
      mac.init(SecretKeySpec(passkey.bytes("prfSeed"), "HmacSHA256"))
      for (slot in salts.keys()) results.put(slot, mac.doFinal(salts.bytes(slot)).base64url())
    }
    return JSONObject()
      .put("rawId", passkey.getString("id"))
      .put("authenticatorAttachment", "platform")
      .put("response", response)
      .put("clientExtensionResults", JSONObject().put("prf", JSONObject().put("results", results)))
      .toString()
  }

  /**
   * WebAuthn's authenticator data: the domain's hash, the flags and a counter of 0. The flags say
   * the user was present and verified, and the passkey is backed up, as a synced one is.
   */
  private fun authenticatorData(rpId: String, attested: ByteArray?): ByteArray {
    val flags = 0x01 or 0x04 or 0x08 or 0x10 or (if (attested == null) 0 else 0x40)
    return sha256(rpId.toByteArray()) + bytes(flags, 0, 0, 0, 0) + (attested ?: bytes())
  }

  /**
   * The CBOR attestation object `{fmt: "none", attStmt: {}, authData}` of a new passkey, whose
   * provider id is all zeros and whose public key is in COSE's form.
   */
  private fun attestation(key: ECPublicKey, id: ByteArray, rpId: String): ByteArray {
    val cose = bytes(0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20) +
      coordinate(key.w.affineX) + bytes(0x22, 0x58, 0x20) + coordinate(key.w.affineY)
    val data = authenticatorData(rpId, ByteArray(16) + bytes(0, id.size) + id + cose)
    return bytes(0xa3, 0x63) + "fmt".toByteArray() + bytes(0x64) + "none".toByteArray() +
      bytes(0x67) + "attStmt".toByteArray() + bytes(0xa0) +
      bytes(0x68) + "authData".toByteArray() + bytes(0x58, data.size) + data
  }

  /** `value` in 32 bytes: `toByteArray` adds a sign byte or drops leading zeros. */
  private fun coordinate(value: BigInteger): ByteArray {
    val bytes = value.toByteArray().takeLast(32).toByteArray()
    return ByteArray(32 - bytes.size) + bytes
  }

  /** The type and then the challenge, where the account contract reads it. */
  private fun clientData(type: String, options: JSONObject): ByteArray {
    val challenge = options.getString("challenge")
    return """{"type":"$type","challenge":"$challenge","origin":"https://localhost"}""".toByteArray()
  }

  private fun JSONObject.bytes(field: String): ByteArray =
    Base64.getUrlDecoder().decode(getString(field))

  private fun bytes(vararg values: Int) = ByteArray(values.size) { values[it].toByte() }

  private fun random(count: Int) = ByteArray(count).also { SecureRandom().nextBytes(it) }

  private fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)
}
