package money.zk.walletengine

import android.app.Activity
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.GetCredentialCancellationException
import java.security.SecureRandom
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/**
 * Asks Android for a passkey of the build's domain through Credential Manager, and gives the
 * passkey's answer as the page reads it, in JSON. Android shows the sheet only for a domain whose
 * Digital Asset Links file names this app (docs/mobile/README.md, "Signing in").
 */
internal class PasskeyPrompt(private val activity: Activity) {
  /** A passkey's answer: Credential Manager's WebAuthn JSON, with bytes as base64url. */
  private class Answer(json: String) {
    val fields = JSONObject(json)
    val response: JSONObject = fields.getJSONObject("response")
    val rawId: ByteArray = decode(fields.getString("rawId"))
  }

  /**
   * A sign-in: the passkey's answer as the page's `PasskeyAssertion`, with the passkey's id, or
   * null when the user dismissed the sheet.
   */
  suspend fun ask(request: PasskeyRequest): Pair<String, ByteArray>? {
    // Random: an account accepts a passkey's signature over a transaction's hash, so a
    // challenge someone chose could be a payment.
    val challenge = ByteArray(32).also { SecureRandom().nextBytes(it) }
    val prf = JSONObject().put(
      "eval",
      JSONObject()
        .put("first", encode(request.prfFirstSalt))
        .put("second", encode(request.prfSecondSalt)),
    )
    val options = options(request, challenge).put("extensions", JSONObject().put("prf", prf))
    val passkey = perform(options) ?: return null
    return json(passkey) to passkey.rawId
  }

  /**
   * `credential`'s signature over a transaction's hash, as the page's `PasskeySignature`, or
   * null when the user dismissed the sheet. Only `PaymentSigner` may ask.
   */
  suspend fun sign(hash: ByteArray, credential: ByteArray, request: PasskeyRequest): String? {
    val allowed = JSONObject().put("type", "public-key").put("id", encode(credential))
    val options = options(request, hash).put("allowCredentials", JSONArray().put(allowed))
    val passkey = perform(options) ?: return null
    return signature(passkey).toString()
  }

  private fun options(request: PasskeyRequest, challenge: ByteArray): JSONObject =
    JSONObject()
      .put("challenge", encode(challenge))
      .put("rpId", request.rpId)
      // A PRF read without user verification is another secret, and an account accepts no
      // signature without it.
      .put("userVerification", "required")

  private suspend fun perform(options: JSONObject): Answer? {
    val request = GetCredentialRequest(listOf(GetPublicKeyCredentialOption(options.toString())))
    val result = try {
      CredentialManager.create(activity).getCredential(activity, request)
    } catch (_: GetCredentialCancellationException) {
      return null
    }
    val passkey = result.credential as? PublicKeyCredential
      ?: throw EngineException(
        "WalletEnginePasskeyAnswer", "Android answered with something other than a passkey.")
    return Answer(passkey.authenticationResponseJson)
  }

  companion object {
    /** What a passkey signed, and its signature: the page's `PasskeySignature`, bytes as hex. */
    private fun signature(passkey: Answer): JSONObject =
      JSONObject()
        .put("authenticatorData", hex(passkey.response.getString("authenticatorData")))
        .put("clientDataJSON", hex(passkey.response.getString("clientDataJSON")))
        .put("signature", hex(passkey.response.getString("signature")))

    /** The page's `PasskeyAssertion`: bytes as hex, and the credential id as base64url. */
    private fun json(passkey: Answer): String {
      val answer = signature(passkey).put("credentialId", encode(passkey.rawId))
      when (passkey.fields.optString("authenticatorAttachment")) {
        "platform" -> answer.put("attachment", "platform")
        "cross-platform" -> answer.put("attachment", "cross-platform")
      }
      val name = passkey.response.optString("userHandle")
      if (!passkey.response.isNull("userHandle") && name.isNotEmpty()) {
        answer.put("userHandle", hex(name))
      }
      val prf = passkey.fields.optJSONObject("clientExtensionResults")
        ?.optJSONObject("prf")?.optJSONObject("results")
      prf?.optString("first")?.takeIf { it.isNotEmpty() }?.let { answer.put("prfFirst", hex(it)) }
      prf?.optString("second")?.takeIf { it.isNotEmpty() }?.let { answer.put("prfSecond", hex(it)) }
      return answer.toString()
    }

    private fun encode(bytes: ByteArray): String =
      Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    private fun decode(text: String): ByteArray = Base64.getUrlDecoder().decode(text)

    private fun hex(base64url: String): String = decode(base64url).toHex()
  }
}

internal fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

/** Null when `this` is not whole bytes of hex. */
internal fun String.hexToBytes(): ByteArray? {
  if (length % 2 != 0) return null
  return ByteArray(length / 2) { i ->
    substring(i * 2, i * 2 + 2).toIntOrNull(16)?.toByte() ?: return null
  }
}
