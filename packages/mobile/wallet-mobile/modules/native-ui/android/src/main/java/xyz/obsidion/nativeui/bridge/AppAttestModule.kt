package xyz.obsidion.nativeui.bridge

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.IntegrityTokenRequest
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.UUID
import kotlinx.coroutines.delay
import kotlinx.coroutines.tasks.await
import org.json.JSONArray
import org.json.JSONObject

private class AttestException(code: String, message: String) : CodedException(code, message, null)

private val P256_N = BigInteger("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551", 16)

private const val KEY_ALIAS_PREFIX = "obsidion_attest_"
private const val ANDROID_KEY_STORE = "AndroidKeyStore"

/**
 * Android counterpart of ios/Bridge/Shared/AppAttestModule.swift. Apple's App Attest is replaced by
 * hardware Keystore key attestation combined with a classic Play Integrity request; attestKey returns a
 * base64 JSON envelope the backend verifies instead of a DCAppAttest attestation object.
 */
class AppAttestModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AppAttest")

    Function("isSupported") {
      val context = appContext.reactContext ?: return@Function false
      val gmsAvailable =
        GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS
      gmsAvailable && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
    }

    AsyncFunction("generateKey") {
      val alias = KEY_ALIAS_PREFIX + UUID.randomUUID()
      try {
        generateHardwareKey(alias)
      } catch (e: Exception) {
        throw AttestException("GENERATE_KEY_FAILED", "Failed to generate key: ${e.message}")
      }
      alias
    }

    AsyncFunction("attestKey") Coroutine { keyId: String, clientDataHashB64: String ->
      val clientDataHash = decodeClientDataHash(clientDataHashB64)
      try {
        val rawSignature = signHash(keyId, clientDataHash)
        // Nonce binds the Play Integrity verdict to this key's signature over the client data.
        val nonce = Base64.encodeToString(
          MessageDigest.getInstance("SHA-256").digest(clientDataHash + rawSignature),
          Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
        )
        val integrityToken = withRetry { requestIntegrityToken(nonce) }
        val chain = keyStore().getCertificateChain(keyId)
          ?: throw AttestException("ATTEST_FAILED", "No attestation certificate chain for key")

        val envelope = JSONObject().apply {
          put("format", "android-play-integrity-keystore")
          put("keyId", keyId)
          put("clientDataHash", Base64.encodeToString(clientDataHash, Base64.NO_WRAP))
          put("signature", Base64.encodeToString(rawSignature, Base64.NO_WRAP))
          put("integrityToken", integrityToken)
          put(
            "keyAttestation",
            JSONObject().apply {
              put("publicKey", Base64.encodeToString(chain[0].publicKey.encoded, Base64.NO_WRAP))
              put("certificates", JSONArray(chain.map { Base64.encodeToString(it.encoded, Base64.NO_WRAP) }))
            },
          )
        }
        Base64.encodeToString(envelope.toString().toByteArray(), Base64.NO_WRAP)
      } catch (e: CodedException) {
        throw e
      } catch (e: Exception) {
        throw AttestException("ATTEST_FAILED", "Failed to attest key: ${e.message}")
      }
    }

    AsyncFunction("generateAssertion") { keyId: String, clientDataHashB64: String ->
      val clientDataHash = decodeClientDataHash(clientDataHashB64)
      try {
        val rawSignature = signHash(keyId, clientDataHash)
        val envelope = JSONObject().apply {
          put("format", "android-keystore-assertion")
          put("keyId", keyId)
          put("clientDataHash", Base64.encodeToString(clientDataHash, Base64.NO_WRAP))
          put("signature", Base64.encodeToString(rawSignature, Base64.NO_WRAP))
        }
        Base64.encodeToString(envelope.toString().toByteArray(), Base64.NO_WRAP)
      } catch (e: CodedException) {
        throw e
      } catch (e: Exception) {
        throw AttestException("ASSERTION_FAILED", "Failed to generate assertion: ${e.message}")
      }
    }
  }

  private fun decodeClientDataHash(b64: String): ByteArray {
    val bytes = try {
      Base64.decode(b64, Base64.DEFAULT)
    } catch (e: IllegalArgumentException) {
      throw AttestException("INVALID_HASH", "clientDataHash must be base64-encoded")
    }
    if (bytes.size >= 32) return bytes
    // Left-pad so shorter hashes still sign a fixed 32-byte message.
    return ByteArray(32 - bytes.size) + bytes
  }

  private fun generateHardwareKey(alias: String) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && strongBoxAvailable()) {
      try {
        generateKeyPair(alias, useStrongBox = true)
        return
      } catch (e: StrongBoxUnavailableException) {
        // Fall back to TEE.
      }
    }
    generateKeyPair(alias, useStrongBox = false)
  }

  private fun generateKeyPair(alias: String, useStrongBox: Boolean) {
    val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN).run {
      setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      setDigests(KeyProperties.DIGEST_SHA256)
      setAttestationChallenge(alias.toByteArray())
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && useStrongBox) {
        setIsStrongBoxBacked(true)
      }
      build()
    }
    KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEY_STORE).run {
      initialize(spec)
      generateKeyPair()
    }
  }

  private fun strongBoxAvailable(): Boolean {
    val context = appContext.reactContext ?: return false
    return context.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_STRONGBOX_KEYSTORE)
  }

  private fun keyStore(): KeyStore = KeyStore.getInstance(ANDROID_KEY_STORE).apply { load(null) }

  private fun signHash(alias: String, clientDataHash: ByteArray): ByteArray {
    val keyStore = keyStore()
    if (!keyStore.containsAlias(alias)) throw AttestException("KEY_NOT_FOUND", "Key not found: $alias")
    val key = keyStore.getKey(alias, null) as? PrivateKey
      ?: throw AttestException("KEY_NOT_FOUND", "Not a private key: $alias")
    val der = Signature.getInstance("SHA256withECDSA").run {
      initSign(key)
      update(clientDataHash)
      sign()
    }
    return derToRawLowS(der)
  }

  // DER ECDSA sig → raw 64-byte r||s. s is canonicalized to low-S so the signature is non-malleable
  // and matches what circuit/backend verifiers expect.
  private fun derToRawLowS(der: ByteArray): ByteArray {
    var i = 0
    if (der[i++].toInt() != 0x30) throw AttestException("ATTEST_FAILED", "Signature is not a DER sequence")
    if (der[i].toInt() and 0x80 != 0) i += der[i].toInt() and 0x7f
    i++
    fun readInt(): BigInteger {
      if (der[i++].toInt() != 0x02) throw AttestException("ATTEST_FAILED", "Malformed DER signature")
      val len = der[i++].toInt() and 0xff
      val v = BigInteger(1, der.copyOfRange(i, i + len))
      i += len
      return v
    }
    val r = readInt()
    var s = readInt()
    if (s > P256_N.shiftRight(1)) s = P256_N - s
    return pad32(r) + pad32(s)
  }

  private fun pad32(v: BigInteger): ByteArray {
    val bytes = v.toByteArray().let { if (it.size > 32) it.copyOfRange(it.size - 32, it.size) else it }
    return ByteArray(32 - bytes.size) + bytes
  }

  private suspend fun requestIntegrityToken(nonce: String): String {
    val context = appContext.reactContext
      ?: throw AttestException("ATTEST_FAILED", "React context is null")
    val request = IntegrityTokenRequest.builder().setNonce(nonce).build()
    return IntegrityManagerFactory.create(context).requestIntegrityToken(request).await().token()
  }

  private suspend fun <T> withRetry(
    maxAttempts: Int = 3,
    initialDelayMs: Long = 1000L,
    maxDelayMs: Long = 10000L,
    operation: suspend () -> T,
  ): T {
    var currentDelay = initialDelayMs
    var lastException: Exception? = null
    repeat(maxAttempts) { attempt ->
      try {
        return operation()
      } catch (e: Exception) {
        lastException = e
        if (attempt < maxAttempts - 1) {
          delay(currentDelay)
          currentDelay = (currentDelay * 2).coerceAtMost(maxDelayMs)
        }
      }
    }
    throw lastException ?: AttestException("ATTEST_FAILED", "Operation failed after $maxAttempts attempts")
  }
}
