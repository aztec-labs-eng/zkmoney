package com.obsidionkeys

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import android.util.Base64
import android.util.Log
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.facebook.react.bridge.ReactApplicationContext
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.CountDownLatch
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Android counterpart of ios/SecureKeysBridge.swift.
 *
 * All public methods are SYNCHRONOUS and are called from a detached background
 * thread by the C++ JSI layer (SecureKeysBindings.cpp), which resolves the JS
 * promise via CallInvoker — the same division of labor as the Swift bridge's
 * GCD queues + completion handlers. Errors are thrown as RuntimeException with
 * messages matching the iOS error contracts (the C++ layer strips the class
 * name and rejects with the bare message).
 *
 * iOS -> Android mapping:
 *
 *  - Secure Enclave P-256 signing key (.privateKeyUsage + .biometryAny,
 *    kSecAttrAccessibleWhenUnlockedThisDeviceOnly)
 *      -> AndroidKeyStore EC P-256 key (PURPOSE_SIGN, SHA-256 digest,
 *         StrongBox when available with graceful fallback). When a strong
 *         biometric is enrolled, the key requires user authentication with a
 *         short validity window mirroring iOS's LAContext
 *         touchIDAuthenticationAllowableReuseDuration (3s); when none is
 *         enrolled (emulator / no sensor) the auth requirement is skipped,
 *         mirroring the iOS simulator branch. Signatures are ECDSA-P256 over
 *         SHA-256, low-S normalized, returned as 32-byte hex r/s — identical
 *         to the Swift normalizeSignature output.
 *
 *  - Keychain generic-password items (MSK / grumpkin / identity map)
 *      -> Raw secrets encrypted with a non-exportable AndroidKeyStore
 *         AES-256-GCM key; ciphertext persisted in the
 *         "obsidion_secure_keys" SharedPreferences file under
 *         "<service>/<account>" keys mirroring the iOS service/account pair.
 *         MSK reads are gated behind an explicit BiometricPrompt (parity with
 *         the .biometryAny SecAccessControl on the iOS item: writes are
 *         silent, reads prompt). Grumpkin + identity map are never gated,
 *         matching their iOS accessibility (no biometric flags).
 *
 *  - iCloud Keychain sync for the passkey identity map has NO Android
 *    equivalent. The item is stored locally only (honest degradation): it
 *    does not survive reinstall and does not reach the user's other devices.
 */
class SecureKeysBridge(private val reactContext: ReactApplicationContext) {

  // ==========================================================================
  // Constants (string parity with the iOS bridge)
  // ==========================================================================

  companion object {
    private const val TAG = "SecureKeys"
    private const val ANDROID_KEY_STORE = "AndroidKeyStore"

    /** Mirrors KEYCHAIN_STORE_PREFIX in ios/GenericPasswordStore.swift. */
    private const val SIGNING_KEY_PREFIX = "com.obsidion.keys."

    /** AndroidKeyStore alias of the AES-GCM key that wraps stored secrets. */
    private const val STORAGE_AES_KEY_ALIAS = "com.obsidion.keys.storage_aes"

    /** SharedPreferences file holding the AES-GCM ciphertexts. */
    private const val PREFS_FILE = "obsidion_secure_keys"

    // service/account pairs from SecureKeysBridge.swift, joined as "service/account"
    private const val MSK_PREF_KEY = "obsidion.aztec/aztec_master_secret"
    private const val GRUMPKIN_PREF_KEY = "obsidion.aztec/grumpkin_priv_key"
    private const val IDENTITY_MAP_PREF_KEY = "obsidion.aztec/passkey_identity_map"

    /** Mirrors iOS touchIDAuthenticationAllowableReuseDuration = 3. */
    private const val AUTH_REUSE_SECONDS = 3

    /** P-256 curve order (same constant as P256_ORDER in the Swift bridge). */
    private val P256_ORDER =
      BigInteger("FFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551", 16)
    private val P256_HALF_ORDER: BigInteger = P256_ORDER.shiftRight(1)
  }

  @Volatile private var lastBiometricAuthMs = 0L

  private val prefs: SharedPreferences
    get() = reactContext.getSharedPreferences(PREFS_FILE, Context.MODE_PRIVATE)

  // ==========================================================================
  // Signing key APIs (called from C++)
  // ==========================================================================

  /**
   * Creates (or returns the existing) P-256 signing key for the alias and
   * returns the public key as hex-encoded DER (X.509 SubjectPublicKeyInfo —
   * the same encoding as CryptoKit's publicKey.derRepresentation).
   */
  fun createKeyPair(alias: String): String {
    Log.d(TAG, "createKeyPair called for alias: $alias")
    val fullAlias = SIGNING_KEY_PREFIX + alias
    val ks = keyStore()

    if (ks.containsAlias(fullAlias)) {
      Log.d(TAG, "Existing key found")
      return publicKeyDerHex(fullAlias, alias)
    }

    generateSigningKey(fullAlias)
    Log.d(TAG, "Key created successfully")
    return publicKeyDerHex(fullAlias, alias)
  }

  fun fetchPublicKey(alias: String): String {
    val fullAlias = SIGNING_KEY_PREFIX + alias
    if (!keyStore().containsAlias(fullAlias)) {
      throw RuntimeException("No key found for alias: $alias")
    }
    return publicKeyDerHex(fullAlias, alias)
  }

  /** Matches iOS: resolves true even when no key existed; throws on real errors. */
  fun deleteKeyPair(alias: String): Boolean {
    val fullAlias = SIGNING_KEY_PREFIX + alias
    val ks = keyStore()
    val existedBefore = ks.containsAlias(fullAlias)
    Log.d(TAG, "deleteKeyPair called for alias: $alias (existed: $existedBefore)")
    if (existedBefore) {
      ks.deleteEntry(fullAlias)
    }
    return true
  }

  /**
   * Signs the raw message bytes (hex-decoded) with SHA256withECDSA and returns
   * [rHex, sHex]: 32-byte, zero-padded, lowercase, low-S normalized — matching
   * the Swift bridge's normalizeSignature output exactly.
   */
  fun sign(alias: String, messageHex: String): Array<String> {
    val message = hexToBytes(messageHex) ?: throw RuntimeException("Invalid hex string for message")
    val fullAlias = SIGNING_KEY_PREFIX + alias
    val ks = keyStore()
    val entry = ks.getEntry(fullAlias, null) as? KeyStore.PrivateKeyEntry
      ?: throw RuntimeException("No key found for alias: $alias")

    Log.d(TAG, "Signing with AndroidKeyStore key for $alias")
    val derSignature =
      try {
        signOnce(entry.privateKey, message)
      } catch (e: UserNotAuthenticatedException) {
        // Key requires a recent biometric auth (parity with iOS .biometryAny
        // prompting via LAContext). Prompt, then retry once.
        requireBiometricAuth("Authenticate to sign")
        signOnce(entry.privateKey, message)
      }

    val (r, s) = derToRs(derSignature)
    val normalizedS = if (s > P256_HALF_ORDER) P256_ORDER.subtract(s) else s
    return arrayOf(toHex32(r), toHex32(normalizedS))
  }

  /** Never throws — mirrors the iOS try? readKey behavior. */
  fun hasKey(alias: String): Boolean =
    try {
      keyStore().containsAlias(SIGNING_KEY_PREFIX + alias)
    } catch (e: Exception) {
      false
    }

  // ==========================================================================
  // Master Secret Key (MSK) APIs
  //
  // iOS stores the MSK as a device-local, biometric-gated Keychain item:
  // writes are silent (SecItemAdd), reads trigger Face ID. We mirror that by
  // encrypting at rest with a silent AndroidKeyStore AES-GCM key and gating
  // loadMasterSecret behind an explicit BiometricPrompt.
  // ==========================================================================

  fun storeMasterSecret(value: String) {
    Log.d(TAG, "storeMasterSecret called")
    putEncrypted(MSK_PREF_KEY, value)
  }

  /** Returns null when no MSK is stored (parity with errSecItemNotFound -> nil). */
  fun loadMasterSecret(): String? {
    Log.d(TAG, "loadMasterSecret called")
    val encrypted = prefs.getString(MSK_PREF_KEY, null) ?: return null
    requireBiometricAuth("Authenticate to load master secret")
    return decrypt(encrypted, "master secret")
  }

  fun deleteMasterSecret(): Boolean {
    Log.d(TAG, "deleteMasterSecret called")
    prefs.edit().remove(MSK_PREF_KEY).apply()
    return true
  }

  // ==========================================================================
  // Grumpkin key APIs (no biometric gate — parity with
  // kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly and no access-control flags)
  // ==========================================================================

  fun storeGrumpkinKey(value: String) {
    putEncrypted(GRUMPKIN_PREF_KEY, value)
  }

  fun loadGrumpkinKey(): String? {
    val encrypted = prefs.getString(GRUMPKIN_PREF_KEY, null) ?: return null
    return decrypt(encrypted, "grumpkin key")
  }

  fun grumpkinKeyExists(): Boolean = prefs.contains(GRUMPKIN_PREF_KEY)

  fun deleteGrumpkinKey(): Boolean {
    prefs.edit().remove(GRUMPKIN_PREF_KEY).apply()
    return true
  }

  // ==========================================================================
  // Passkey identity map APIs
  //
  // iOS syncs this item via iCloud Keychain (kSecAttrSynchronizable). Android
  // has no OS-level keychain sync: the item is stored locally only, so it does
  // NOT survive reinstall or reach other devices. Callers already treat a
  // missing map as recoverable (it is public tag <-> address registry data).
  // ==========================================================================

  fun storePasskeyIdentityMap(value: String) {
    putEncrypted(IDENTITY_MAP_PREF_KEY, value)
  }

  fun loadPasskeyIdentityMap(): String? {
    val encrypted = prefs.getString(IDENTITY_MAP_PREF_KEY, null) ?: return null
    return decrypt(encrypted, "passkey identity map")
  }

  fun deletePasskeyIdentityMap(): Boolean {
    prefs.edit().remove(IDENTITY_MAP_PREF_KEY).apply()
    return true
  }

  // ==========================================================================
  // Private helpers — signing key
  // ==========================================================================

  private fun keyStore(): KeyStore =
    KeyStore.getInstance(ANDROID_KEY_STORE).apply { load(null) }

  private fun publicKeyDerHex(fullAlias: String, alias: String): String {
    val cert = keyStore().getCertificate(fullAlias)
      ?: throw RuntimeException("No key found for alias: $alias")
    return bytesToHex(cert.publicKey.encoded)
  }

  private fun generateSigningKey(fullAlias: String) {
    // iOS gates the SE key behind .biometryAny on device but skips the gate on
    // simulator. Mirror: require auth only when a strong biometric is enrolled
    // (requiring auth with nothing enrolled also fails key generation).
    val requireAuth = biometricCapable()
    Log.d(TAG, "Creating AndroidKeyStore key (requireAuth=$requireAuth)")
    try {
      generateSigningKeyInternal(fullAlias, requireAuth, useStrongBox = true)
    } catch (e: Exception) {
      if (isStrongBoxUnavailable(e)) {
        Log.d(TAG, "StrongBox unavailable, falling back to TEE-backed key")
        generateSigningKeyInternal(fullAlias, requireAuth, useStrongBox = false)
      } else {
        throw e
      }
    }
  }

  private fun generateSigningKeyInternal(
    fullAlias: String,
    requireAuth: Boolean,
    useStrongBox: Boolean,
  ) {
    val builder = KeyGenParameterSpec.Builder(fullAlias, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)

    if (requireAuth) {
      builder.setUserAuthenticationRequired(true)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        builder.setUserAuthenticationParameters(
          AUTH_REUSE_SECONDS,
          KeyProperties.AUTH_BIOMETRIC_STRONG,
        )
      } else {
        @Suppress("DEPRECATION")
        builder.setUserAuthenticationValidityDurationSeconds(AUTH_REUSE_SECONDS)
      }
    }

    if (useStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      builder.setIsStrongBoxBacked(true)
    }

    val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEY_STORE)
    generator.initialize(builder.build())
    generator.generateKeyPair()
  }

  private fun signOnce(privateKey: PrivateKey, message: ByteArray): ByteArray {
    // SHA256withECDSA hashes the raw message internally — same as CryptoKit's
    // signature(for:) which SHA-256 digests the message before signing.
    val signature = Signature.getInstance("SHA256withECDSA")
    signature.initSign(privateKey)
    signature.update(message)
    return signature.sign()
  }

  /** Parses a DER ECDSA signature (SEQUENCE { INTEGER r, INTEGER s }) into (r, s). */
  private fun derToRs(der: ByteArray): Pair<BigInteger, BigInteger> {
    var offset = 0
    fun readByte(): Int {
      if (offset >= der.size) throw RuntimeException("Malformed DER signature")
      return der[offset++].toInt() and 0xFF
    }
    fun readLength(): Int {
      var len = readByte()
      if (len and 0x80 != 0) {
        val numBytes = len and 0x7F
        len = 0
        repeat(numBytes) { len = (len shl 8) or readByte() }
      }
      return len
    }

    if (readByte() != 0x30) throw RuntimeException("Malformed DER signature")
    readLength() // sequence length
    if (readByte() != 0x02) throw RuntimeException("Malformed DER signature")
    val rLen = readLength()
    if (offset + rLen > der.size) throw RuntimeException("Malformed DER signature")
    val r = BigInteger(1, der.copyOfRange(offset, offset + rLen))
    offset += rLen
    if (readByte() != 0x02) throw RuntimeException("Malformed DER signature")
    val sLen = readLength()
    if (offset + sLen > der.size) throw RuntimeException("Malformed DER signature")
    val s = BigInteger(1, der.copyOfRange(offset, offset + sLen))
    return r to s
  }

  /** 32-byte zero-padded lowercase hex (matches the Swift hexEncodedString output). */
  private fun toHex32(value: BigInteger): String =
    value.toString(16).padStart(64, '0')

  // ==========================================================================
  // Private helpers — encrypted SharedPreferences storage
  // ==========================================================================

  private fun getOrCreateStorageKey(): SecretKey {
    val ks = keyStore()
    (ks.getKey(STORAGE_AES_KEY_ALIAS, null) as? SecretKey)?.let { return it }

    return try {
      generateStorageKeyInternal(useStrongBox = true)
    } catch (e: Exception) {
      if (isStrongBoxUnavailable(e)) {
        Log.d(TAG, "StrongBox unavailable for storage key, falling back to TEE")
        generateStorageKeyInternal(useStrongBox = false)
      } else {
        throw e
      }
    }
  }

  private fun generateStorageKeyInternal(useStrongBox: Boolean): SecretKey {
    val builder = KeyGenParameterSpec.Builder(
      STORAGE_AES_KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)

    if (useStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      builder.setIsStrongBoxBacked(true)
    }

    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEY_STORE)
    generator.init(builder.build())
    return generator.generateKey()
  }

  private fun isStrongBoxUnavailable(e: Exception): Boolean {
    // StrongBoxUnavailableException is API 28+; compare by name so this class
    // verifies on minSdk 24 devices that will never take the StrongBox path.
    var cause: Throwable? = e
    while (cause != null) {
      if (cause.javaClass.name == "android.security.keystore.StrongBoxUnavailableException") {
        return true
      }
      cause = cause.cause
    }
    return false
  }

  private fun putEncrypted(prefKey: String, value: String) {
    val key = getOrCreateStorageKey()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key)
    val ciphertext = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
    val payload =
      Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" +
        Base64.encodeToString(ciphertext, Base64.NO_WRAP)
    prefs.edit().putString(prefKey, payload).apply()
  }

  private fun decrypt(payload: String, what: String): String {
    val parts = payload.split(":")
    if (parts.size != 2) throw RuntimeException("Unable to load $what: corrupt payload")
    val iv = Base64.decode(parts[0], Base64.NO_WRAP)
    val ciphertext = Base64.decode(parts[1], Base64.NO_WRAP)
    val key = getOrCreateStorageKey()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
    return try {
      String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    } catch (e: Exception) {
      throw RuntimeException("Unable to load $what: ${e.message}")
    }
  }

  // ==========================================================================
  // Private helpers — biometric gating
  // ==========================================================================

  private fun biometricCapable(): Boolean =
    BiometricManager.from(reactContext).canAuthenticate(BIOMETRIC_STRONG) ==
      BiometricManager.BIOMETRIC_SUCCESS

  /**
   * Blocks the calling (background) thread on a BiometricPrompt shown on the
   * main thread. Skipped entirely when no strong biometric is available —
   * parity with the iOS simulator branch that drops the .biometryAny flag.
   * Successful auths are reused for AUTH_REUSE_SECONDS, mirroring iOS's
   * touchIDAuthenticationAllowableReuseDuration.
   */
  private fun requireBiometricAuth(reason: String) {
    if (!biometricCapable()) {
      Log.d(TAG, "No strong biometric available, skipping prompt (simulator parity)")
      return
    }
    if (SystemClock.elapsedRealtime() - lastBiometricAuthMs < AUTH_REUSE_SECONDS * 1000L) {
      return
    }

    val activity = reactContext.currentActivity as? FragmentActivity
      ?: throw RuntimeException("Biometric authentication requires a foreground activity")

    val latch = CountDownLatch(1)
    var errorMessage: String? = null
    val mainExecutor = ContextCompat.getMainExecutor(activity)

    mainExecutor.execute {
      try {
        val prompt = BiometricPrompt(
          activity,
          mainExecutor,
          object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
              latch.countDown()
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
              errorMessage = errString.toString()
              latch.countDown()
            }
            // onAuthenticationFailed is transient (e.g. unrecognized finger);
            // the prompt stays up, so don't complete the latch.
          },
        )
        val promptInfo = BiometricPrompt.PromptInfo.Builder()
          .setTitle("Authentication required")
          .setSubtitle(reason)
          .setNegativeButtonText("Cancel")
          .setAllowedAuthenticators(BIOMETRIC_STRONG)
          .build()
        prompt.authenticate(promptInfo)
      } catch (t: Throwable) {
        errorMessage = t.message ?: "Biometric prompt failed"
        latch.countDown()
      }
    }

    latch.await()
    errorMessage?.let { throw RuntimeException(it) }
    lastBiometricAuthMs = SystemClock.elapsedRealtime()
  }

  // ==========================================================================
  // Private helpers — hex codec (matches Data(fromHexEncodedString:) semantics)
  // ==========================================================================

  /** Returns null on odd length or non-hex characters; does NOT strip 0x (iOS parity). */
  private fun hexToBytes(hex: String): ByteArray? {
    if (hex.length % 2 != 0) return null
    val out = ByteArray(hex.length / 2)
    for (i in out.indices) {
      val hi = Character.digit(hex[i * 2], 16)
      val lo = Character.digit(hex[i * 2 + 1], 16)
      if (hi < 0 || lo < 0) return null
      out[i] = ((hi shl 4) or lo).toByte()
    }
    return out
  }

  private fun bytesToHex(bytes: ByteArray): String {
    val sb = StringBuilder(bytes.size * 2)
    for (b in bytes) {
      sb.append(String.format("%02x", b))
    }
    return sb.toString()
  }
}
