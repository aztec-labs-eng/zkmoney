package money.zk.walletengine

import android.app.Activity
import android.app.KeyguardManager
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.NoCredentialException
import androidx.credentials.exceptions.domerrors.ConstraintError
import androidx.credentials.exceptions.domerrors.DomError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.exceptions.publickeycredential.GetPublicKeyCredentialDomException
import expo.modules.kotlin.exception.CodedException
import java.security.SecureRandom
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/**
 * The phone has no screen lock, which Android needs to create or use a passkey, so no passkey sheet
 * came up. The app's JavaScript reads it by its code, and a sign-up answers the page with
 * `PasskeyCreator.NO_SCREEN_LOCK`.
 */
internal class NoScreenLockException :
  CodedException("WalletEngineNoScreenLock", "This phone has no screen lock, which a passkey needs.", null)

/** Where a backup passkey goes, and the sign-up passkey it must not be. */
internal class PasskeyBackup(val exclude: ByteArray, val onSecurityKey: Boolean)

/**
 * Asks Android for a passkey of the build's domain through Credential Manager, or for a new one,
 * and gives the passkey's answer as the page reads it, in JSON. Android shows the sheet only for a
 * domain whose Digital Asset Links file names this app (internal-docs/mobile/README.md, "Signing in").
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
   * null when the user dismissed the sheet. With `credential`, Android offers that passkey alone;
   * without, every passkey of the domain, another device's included. Throws `WalletEngineNoPasskey`
   * when Android has none to offer, and `NoScreenLockException` on a phone with no screen lock.
   */
  suspend fun ask(request: PasskeyRequest, credential: ByteArray? = null): Pair<String, ByteArray>? {
    requireScreenLock()
    val options = options(request, challenge()).put("extensions", JSONObject().put("prf", prf(request)))
    if (credential != null) {
      val allowed = JSONObject().put("type", "public-key").put("id", encode(credential))
      options.put("allowCredentials", JSONArray().put(allowed))
    }
    val passkey = try {
      perform(options) ?: return null
    } catch (_: NoCredentialException) {
      throw EngineException("WalletEngineNoPasskey", "This phone has no passkey for zk.money to offer.")
    } catch (e: GetPublicKeyCredentialDomException) {
      throw if (lockMissing(e.domError, e.errorMessage)) NoScreenLockException() else e
    }
    return json(passkey) to passkey.rawId
  }

  /**
   * A new passkey for `userName`, as the page's `PasskeyRegistration`, with the passkey's id, or
   * null when the user dismissed the sheet. The page wrote `userHandle`; Android stores it with the
   * passkey and hands it back at each sign-in. A `backup` passkey goes on a security key or in a
   * manager other than the sign-up passkey's. Throws `NoScreenLockException` on a phone with no
   * screen lock.
   */
  suspend fun create(
    userName: String,
    userHandle: ByteArray,
    request: PasskeyRequest,
    backup: PasskeyBackup? = null,
  ): Pair<String, ByteArray>? {
    requireScreenLock()
    val selection = if (backup?.onSecurityKey == true) {
      // A key with no room left for a discoverable passkey still makes one.
      JSONObject().put("authenticatorAttachment", "cross-platform").put("residentKey", "preferred")
    } else {
      // A passkey in a manager on this phone.
      JSONObject()
        .put("authenticatorAttachment", "platform")
        .put("residentKey", "required")
        .put("requireResidentKey", true)
    }
    val options = JSONObject()
      // Random, as for a sign-in: the page never picks what a passkey signs.
      .put("challenge", encode(challenge()))
      // Android needs a name to show for the domain, and iOS asks with none, so it is the domain.
      .put("rp", JSONObject().put("id", request.rpId).put("name", request.rpId))
      .put(
        "user",
        JSONObject().put("id", encode(userHandle)).put("name", userName).put("displayName", userName),
      )
      // The account verifies a P-256 key alone.
      .put("pubKeyCredParams", JSONArray().put(JSONObject().put("type", "public-key").put("alg", -7)))
      // A PRF read without user verification is another secret.
      .put("authenticatorSelection", selection.put("userVerification", "required"))
      .put("attestation", "none")
      .put("extensions", JSONObject().put("prf", prf(request)))
    if (backup != null) {
      // The manager or key that holds the sign-up passkey refuses, so the person picks another one.
      val signUp = JSONObject().put("type", "public-key").put("id", encode(backup.exclude))
      options.put("excludeCredentials", JSONArray().put(signUp))
        .put("hints", JSONArray().put(if (backup.onSecurityKey) "security-key" else "client-device"))
    }
    val created = try {
      CredentialManager.create(activity)
        .createCredential(activity, CreatePublicKeyCredentialRequest(options.toString()))
    } catch (_: CreateCredentialCancellationException) {
      return null
    } catch (e: CreatePublicKeyCredentialDomException) {
      throw if (lockMissing(e.domError, e.errorMessage)) NoScreenLockException() else e
    }
    val passkey = created as? CreatePublicKeyCredentialResponse
      ?: throw EngineException(
        "WalletEnginePasskeyAnswer", "Android answered with something other than a passkey.")
    val answer = Answer(passkey.registrationResponseJson)
    return registration(answer) to answer.rawId
  }

  /**
   * The PRF of `credential`, a passkey just created whose creation gave none, as the page's
   * `PasskeyAssertion`, or null when the user dismissed the sheet. Only `PasskeyCreator` may ask.
   */
  suspend fun read(credential: ByteArray, request: PasskeyRequest, onSecurityKey: Boolean): String? {
    val allowed = JSONObject().put("type", "public-key").put("id", encode(credential))
    val options = options(request, challenge())
      .put("allowCredentials", JSONArray().put(allowed))
      .put("extensions", JSONObject().put("prf", prf(request)))
    if (onSecurityKey) options.put("hints", JSONArray().put("security-key"))
    val passkey = perform(options) ?: return null
    return json(passkey)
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

  /** Refuses before any sheet comes up on a phone with no screen lock, whose sheet Android refuses. */
  private fun requireScreenLock() {
    if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == false) {
      throw NoScreenLockException()
    }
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
    /**
     * Whether Credential Manager refused for want of a screen lock: Google Play services' constraint
     * error, in its words for it. The check before the sheet and the sheet itself can disagree.
     */
    internal fun lockMissing(error: DomError, message: CharSequence?): Boolean =
      error is ConstraintError && message?.contains("screen lock", ignoreCase = true) == true

    /**
     * Random: an account accepts a passkey's signature over a transaction's hash, so a challenge
     * someone chose could be a payment.
     */
    private fun challenge(): ByteArray = ByteArray(32).also { SecureRandom().nextBytes(it) }

    /** The wallet's two salts, each in the slot the page reads it from. */
    private fun prf(request: PasskeyRequest): JSONObject = JSONObject().put(
      "eval",
      JSONObject()
        .put("first", encode(request.prfFirstSalt))
        .put("second", encode(request.prfSecondSalt)),
    )

    /** What a passkey signed, and its signature: the page's `PasskeySignature`, bytes as hex. */
    private fun signature(passkey: Answer): JSONObject =
      JSONObject()
        .put("authenticatorData", hex(passkey.response.getString("authenticatorData")))
        .put("clientDataJSON", hex(passkey.response.getString("clientDataJSON")))
        .put("signature", hex(passkey.response.getString("signature")))

    /** The page's `PasskeyAssertion`: bytes as hex, and the credential id as base64url. */
    private fun json(passkey: Answer): String {
      val answer = signature(passkey).put("credentialId", encode(passkey.rawId))
      val name = passkey.response.optString("userHandle")
      if (!passkey.response.isNull("userHandle") && name.isNotEmpty()) {
        answer.put("userHandle", hex(name))
      }
      return withAttachmentAndPrf(answer, passkey).toString()
    }

    /**
     * The page's `PasskeyRegistration`: bytes as hex, and the credential id as base64url. The page
     * reads the new key, its flags and its provider from the attestation object, and tells a
     * security key by its `transports`.
     */
    private fun registration(passkey: Answer): String {
      val answer = JSONObject()
        .put("credentialId", encode(passkey.rawId))
        .put("attestationObject", hex(passkey.response.getString("attestationObject")))
        .put("clientDataJSON", hex(passkey.response.getString("clientDataJSON")))
        .putOpt("transports", passkey.response.optJSONArray("transports"))
      // A provider may create a passkey without evaluating the salts. The page then asks `read`.
      return withAttachmentAndPrf(answer, passkey).toString()
    }

    /** The kind of authenticator that answered, when Android names one, and the PRF outputs. */
    private fun withAttachmentAndPrf(answer: JSONObject, passkey: Answer): JSONObject {
      when (passkey.fields.optString("authenticatorAttachment")) {
        "platform" -> answer.put("attachment", "platform")
        "cross-platform" -> answer.put("attachment", "cross-platform")
      }
      val prf = passkey.fields.optJSONObject("clientExtensionResults")
        ?.optJSONObject("prf")?.optJSONObject("results")
      prf?.optString("first")?.takeIf { it.isNotEmpty() }?.let { answer.put("prfFirst", hex(it)) }
      prf?.optString("second")?.takeIf { it.isNotEmpty() }?.let { answer.put("prfSecond", hex(it)) }
      return answer
    }

    private fun encode(bytes: ByteArray): String = bytes.base64url()

    private fun decode(text: String): ByteArray = Base64.getUrlDecoder().decode(text)

    private fun hex(base64url: String): String = decode(base64url).toHex()
  }
}

internal fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

internal fun ByteArray.base64url(): String = Base64.getUrlEncoder().withoutPadding().encodeToString(this)

/** Null when `this` is not whole bytes of hex. */
internal fun String.hexToBytes(): ByteArray? {
  if (length % 2 != 0) return null
  return ByteArray(length / 2) { i ->
    substring(i * 2, i * 2 + 2).toIntOrNull(16)?.toByte() ?: return null
  }
}
