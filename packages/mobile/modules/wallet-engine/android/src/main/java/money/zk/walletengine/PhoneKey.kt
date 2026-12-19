package money.zk.walletengine

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.system.Os
import android.system.OsConstants
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.math.BigInteger
import java.nio.ByteBuffer
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

/**
 * The phone key signs no more: a fingerprint or face was added, or all were removed, since it was
 * made, or the key is gone. The app's JavaScript reads it by its code.
 */
internal class PhoneKeyInvalidatedException : CodedException(
  "WalletEnginePhoneKeyInvalidated",
  "The phone key no longer signs: this phone's fingerprints or faces changed since it was made.",
  null,
)

/**
 * The slot holds no phone key, or the account the phone remembers lists none. The app's JavaScript
 * reads it by its code.
 */
internal class PhoneKeyMissingException : CodedException(
  "WalletEnginePhoneKeyMissing",
  "This phone holds no phone key for the account.",
  null,
)

/**
 * The fingerprint or face check can't approve the key now: Android locked it after too many tries,
 * its sensor is busy, or it waits for a security update. No key was used.
 */
internal class PhoneKeyUnavailableException : CodedException(
  "WalletEnginePhoneKeyCheck",
  "The fingerprint or face check can't approve the phone key now.",
  null,
)

/**
 * The account's second key, made on this phone: a P-256 key of the Android Keystore that signs as a
 * passkey would, in StrongBox where the phone has one, else in other secure hardware. Only a strong
 * fingerprint or face approves each use, never the screen lock, and Android makes it unusable when
 * a fingerprint or face is added or all are removed. The account installs it as a backup passkey,
 * with a marked credential id and a random secret that stands in for a passkey's PRF output: the
 * page seals the account's master key under it. The secret is sealed by a Keystore AES key behind
 * the same check, in the one sheet that makes the key. The sealed secret, its IV, the credential id
 * and the public key sit in `no_backup/`, which enters no backup or transfer, and Android deletes
 * all of it on uninstall and on clear data. Each account has a key of its own, in `slot`
 * (`PhoneKeySlot`), whose file is named by the slot. Each key's Keystore entries are named by its
 * credential id, so a new key replaces its slot's last one only once its sheet passed. The words of
 * each sheet come from the app. `make`, `sign` and `open` do the Keystore's work off the main
 * thread and show the sheet on it.
 */
internal class PhoneKey(private val context: Context, private val slot: PhoneKeySlot) {
  /** Whether the slot holds a phone key, and whether it still signs. */
  enum class State {
    NONE,
    READY,
    /** The key is gone, or a fingerprint or face changed since it was made. */
    INVALIDATED,
  }

  /**
   * A key with its secret, as the page installs it or signs in with it: the credential id as
   * base64url, the public key's x and y and the secret as lowercase hex.
   */
  class Made(val credentialId: String, val pubkey: String, val secret: String)

  /** What `no_backup/` keeps of the key. */
  private class Saved(
    val credentialId: ByteArray,
    val pubkey: ByteArray,
    val iv: ByteArray,
    val sealed: ByteArray,
  )

  /** The words of a sheet: `subtitle` may be null, `cancel` is its button. */
  private class Words(val title: String, val subtitle: String?, val cancel: String)

  companion object {
    private const val PREFIX = "money.zk.wallet.phone-key."
    private const val SEAL = "AES/GCM/NoPadding"
    private const val ID_BYTES = 16
    /**
     * The first bytes of every phone key's credential id, `zkpk`: another phone's page tells a
     * phone key from a backup passkey on the account by them.
     */
    private val ID_MARK = "zkpk".toByteArray()
    private const val PUBKEY_BYTES = 64
    private const val IV_BYTES = 12
    private const val SECRET_BYTES = 32
    /** The secret, then GCM's 16-byte tag. */
    private const val SEALED_BYTES = SECRET_BYTES + 16
    private const val TAG_BITS = 128

    /**
     * The answer in place of a signature while the fingerprint or face check can't approve the key
     * now: no signature was made, and the page asks the passkey instead.
     */
    const val UNAVAILABLE_ANSWER = "{\"unavailable\":true}"

    /** Whether this phone can make a phone key: it has a strong fingerprint or face set up. */
    fun available(context: Context): Boolean = UnlockMethod.ready(context)
  }

  private val folder = context.noBackupFilesDir
  private val file = File(folder, slot.file)
  private val random = SecureRandom()

  /**
   * The slot's phone key's state, read with no sheet: Android refuses to start a signature with a
   * key it made unusable.
   */
  fun state(): State {
    val saved = saved() ?: return State.NONE
    val key = keystore().getKey(signer(saved.credentialId), null) as? PrivateKey
      ?: return State.INVALIDATED
    return try {
      Signature.getInstance("SHA256withECDSA").initSign(key)
      State.READY
    } catch (e: KeyPermanentlyInvalidatedException) {
      State.INVALIDATED
    }
  }

  /**
   * The slot's phone key's credential id as base64url and public key as hex, read with no sheet.
   */
  fun credential(): Pair<String, String>? =
    saved()?.let { it.credentialId.base64url() to it.pubkey.toHex() }

  /**
   * Makes a phone key in the slot, in place of the slot's earlier key, behind one sheet for a
   * strong fingerprint or face that also seals the secret. The empty slot takes no new key. Null
   * when the sheet was closed, which leaves the earlier key as it was. A failure leaves no part of
   * the new key.
   */
  suspend fun make(
    activity: FragmentActivity,
    title: String,
    subtitle: String?,
    cancel: String,
  ): Made? {
    if (slot.name.isEmpty()) {
      throw EngineException("WalletEngineRefused", "a new phone key goes in an account's slot")
    }
    val id = ID_MARK + ByteArray(ID_BYTES - ID_MARK.size).also(random::nextBytes)
    var kept = false
    try {
      val (pubkey, seal) = withContext(Dispatchers.IO) { generate(id) }
      val words = Words(title, subtitle, cancel)
      val passed = withContext(Dispatchers.Main) {
        ask(activity, BiometricPrompt.CryptoObject(seal), words)
      } ?: return null
      val cipher = passed.cipher
        ?: throw EngineException("WalletEngineRefused", "the sheet passed without the cipher")
      return withContext(Dispatchers.IO) {
        val secret = ByteArray(SECRET_BYTES).also(random::nextBytes)
        try {
          save(Saved(id, pubkey, cipher.iv, cipher.doFinal(secret)))
          kept = true
          // The slot's earlier key goes once the new one is saved, with any entry no slot keeps,
          // which a failed delete left.
          runCatching { unkept().forEach(keystore()::deleteEntry) }
          Made(id.base64url(), pubkey.toHex(), secret.toHex())
        } finally {
          secret.fill(0)
        }
      }
    } finally {
      if (!kept) runCatching { listOf(signer(id), sealer(id)).forEach(keystore()::deleteEntry) }
    }
  }

  /**
   * The phone key's signature over a transaction's `hash`, as a passkey of `rpId` would give it:
   * the page's `PasskeySignature` in JSON, its signature in DER. One sheet for a strong fingerprint
   * or face. Null when the sheet was closed, and `UNAVAILABLE_ANSWER` while the check can't approve
   * the key now, such as after too many tries. Throws `PhoneKeyInvalidatedException` when the key
   * signs no more.
   */
  suspend fun sign(
    activity: FragmentActivity,
    hash: ByteArray,
    rpId: String,
    title: String,
    subtitle: String?,
    cancel: String,
  ): String? {
    if (hash.size != 32) {
      throw EngineException("WalletEngineRefused", "a transaction's hash is 32 bytes")
    }
    val signature = withContext(Dispatchers.IO) {
      val saved = saved()
        ?: throw EngineException("WalletEngineRefused", "this slot has no phone key")
      val key = keystore().getKey(signer(saved.credentialId), null) as? PrivateKey
        ?: throw PhoneKeyInvalidatedException()
      invalidating { Signature.getInstance("SHA256withECDSA").apply { initSign(key) } }
    }
    val words = Words(title, subtitle, cancel)
    val passed = try {
      withContext(Dispatchers.Main) {
        ask(activity, BiometricPrompt.CryptoObject(signature), words)
      } ?: return null
    } catch (e: PhoneKeyUnavailableException) {
      return UNAVAILABLE_ANSWER
    }
    val approved = passed.signature
      ?: throw EngineException("WalletEngineRefused", "the sheet passed without the signature")
    val authenticatorData = PhoneKeyAnswer.authenticatorData(rpId)
    val clientDataJSON = PhoneKeyAnswer.clientDataJSON(hash, rpId)
    val der = withContext(Dispatchers.IO) {
      invalidating {
        approved.update(PhoneKeyAnswer.signed(authenticatorData, clientDataJSON))
        approved.sign()
      }
    }
    return PhoneKeyAnswer.json(authenticatorData, clientDataJSON, der)
  }

  /**
   * The slot's phone key with its secret, as the page signs in with it, behind one sheet for a
   * strong fingerprint or face that opens the sealed secret. Null when the sheet was closed. Throws
   * `PhoneKeyMissingException` when the slot holds no key, `PhoneKeyInvalidatedException` when it
   * opens no more, and `PhoneKeyUnavailableException` while the check can't approve it now, such as
   * after too many tries.
   */
  suspend fun open(
    activity: FragmentActivity,
    title: String,
    subtitle: String?,
    cancel: String,
  ): Made? {
    val (saved, opener) = withContext(Dispatchers.IO) {
      when (state()) {
        State.NONE -> throw PhoneKeyMissingException()
        State.INVALIDATED -> throw PhoneKeyInvalidatedException()
        State.READY -> {}
      }
      val saved = saved() ?: throw PhoneKeyMissingException()
      val key = keystore().getKey(sealer(saved.credentialId), null) as? SecretKey
        ?: throw PhoneKeyInvalidatedException()
      saved to invalidating {
        Cipher.getInstance(SEAL).apply {
          init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, saved.iv))
        }
      }
    }
    val words = Words(title, subtitle, cancel)
    val passed = withContext(Dispatchers.Main) {
      ask(activity, BiometricPrompt.CryptoObject(opener), words)
    } ?: return null
    val cipher = passed.cipher
      ?: throw EngineException("WalletEngineRefused", "the sheet passed without the cipher")
    return withContext(Dispatchers.IO) {
      val secret = invalidating { cipher.doFinal(saved.sealed) }
      try {
        Made(saved.credentialId.base64url(), saved.pubkey.toHex(), secret.toHex())
      } finally {
        secret.fill(0)
      }
    }
  }

  /**
   * Deletes the slot's key and what `no_backup/` keeps of it, and no other slot's. The file goes
   * last, so a key whose delete failed reads as invalidated.
   */
  fun forget() {
    val keystore = keystore()
    saved()?.let { listOf(signer(it.credentialId), sealer(it.credentialId)) }
      ?.forEach(keystore::deleteEntry)
    if (file.exists() && !file.delete()) throw IOException("could not delete the phone key")
  }

  /**
   * The key pair and the sealing key of credential `id`, checked to sit in secure hardware: the
   * public key's x and y, and the cipher the sheet unlocks to seal the secret.
   */
  private fun generate(id: ByteArray): Pair<ByteArray, Cipher> {
    val strongBox =
      context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
    val pair = inStrongBoxOrTee(strongBox) { inStrongBox ->
      KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").run {
        val spec = KeyGenParameterSpec.Builder(signer(id), KeyProperties.PURPOSE_SIGN)
          .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
          .setDigests(KeyProperties.DIGEST_SHA256)
        initialize(spec.checked(inStrongBox).build())
        generateKeyPair()
      }
    }
    val sealing = inStrongBoxOrTee(strongBox) { inStrongBox ->
      KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
        val spec = KeyGenParameterSpec.Builder(
          sealer(id), KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
          .setKeySize(256)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        init(spec.checked(inStrongBox).build())
        generateKey()
      }
    }
    val signingInfo = KeyFactory.getInstance(pair.private.algorithm, "AndroidKeyStore")
      .getKeySpec(pair.private, KeyInfo::class.java)
    val sealingInfo = SecretKeyFactory.getInstance(sealing.algorithm, "AndroidKeyStore")
      .getKeySpec(sealing, KeyInfo::class.java) as KeyInfo
    if (!secure(signingInfo) || !secure(sealingInfo)) {
      throw EngineException("WalletEngineRefused", "this phone keeps no key in secure hardware")
    }
    val point = (pair.public as ECPublicKey).w
    // The Keystore picks the IV.
    val seal = Cipher.getInstance(SEAL).apply { init(Cipher.ENCRYPT_MODE, sealing) }
    return coordinate(point.affineX) + coordinate(point.affineY) to seal
  }

  /** `make`'s key in StrongBox where the phone has one, and without StrongBox when it refuses. */
  private fun <T> inStrongBoxOrTee(strongBox: Boolean, make: (inStrongBox: Boolean) -> T): T {
    if (strongBox) {
      try {
        return make(true)
      } catch (e: StrongBoxUnavailableException) {
        // The phone names StrongBox and has none to give: the key is made without it.
      }
    }
    return make(false)
  }

  /**
   * The key opens after a check of a strong fingerprint or face on each use, and Android makes it
   * unusable when a fingerprint or face is added or all are removed.
   */
  private fun KeyGenParameterSpec.Builder.checked(
    inStrongBox: Boolean,
  ): KeyGenParameterSpec.Builder {
    setUserAuthenticationRequired(true)
    setInvalidatedByBiometricEnrollment(true)
    setIsStrongBoxBacked(inStrongBox)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
    } else {
      @Suppress("DEPRECATION")
      setUserAuthenticationValidityDurationSeconds(-1)
    }
    return this
  }

  /**
   * Whether the key sits in secure hardware: the TEE, StrongBox, or a secure level Android can't
   * name. Before Android 12, `isInsideSecureHardware` answers the same question.
   */
  private fun secure(info: KeyInfo): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      return info.securityLevel in setOf(
        KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT,
        KeyProperties.SECURITY_LEVEL_STRONGBOX,
        KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE,
      )
    }
    @Suppress("DEPRECATION")
    val inside = info.isInsideSecureHardware
    return inside
  }

  /**
   * The sheet for a strong fingerprint or face, once the app is in front: `crypto` once it passed,
   * null when it was closed. Called on the main thread.
   */
  private suspend fun ask(
    activity: FragmentActivity,
    crypto: BiometricPrompt.CryptoObject,
    words: Words,
  ): BiometricPrompt.CryptoObject? {
    if (!awaitInFront(activity)) return null
    return suspendCancellableCoroutine { done ->
      val prompt = BiometricPrompt(
        activity,
        ContextCompat.getMainExecutor(activity),
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            if (done.isActive) done.resume(result.cryptoObject)
          }

          override fun onAuthenticationError(code: Int, text: CharSequence) {
            if (!done.isActive) return
            when (code) {
              BiometricPrompt.ERROR_NEGATIVE_BUTTON,
              BiometricPrompt.ERROR_USER_CANCELED,
              BiometricPrompt.ERROR_CANCELED,
              BiometricPrompt.ERROR_TIMEOUT -> done.resume(null)
              BiometricPrompt.ERROR_LOCKOUT,
              BiometricPrompt.ERROR_LOCKOUT_PERMANENT,
              BiometricPrompt.ERROR_HW_UNAVAILABLE,
              BiometricPrompt.ERROR_SECURITY_UPDATE_REQUIRED ->
                done.resumeWithException(PhoneKeyUnavailableException())
              else -> done.resumeWithException(
                EngineException(
                  "WalletEnginePhoneKeyCheck", "the fingerprint or face check ended: $text",
                ),
              )
            }
          }
        },
      )
      val info = BiometricPrompt.PromptInfo.Builder()
        .setTitle(words.title)
        .apply { if (!words.subtitle.isNullOrEmpty()) setSubtitle(words.subtitle) }
        .setNegativeButtonText(words.cancel)
        .setAllowedAuthenticators(BIOMETRIC_STRONG)
        .setConfirmationRequired(false)
        .build()
      prompt.authenticate(info, crypto)
      done.invokeOnCancellation { activity.runOnUiThread { prompt.cancelAuthentication() } }
    }
  }

  /** `work`, with Android's refusal of a key it made unusable as `PhoneKeyInvalidatedException`. */
  private fun <T> invalidating(work: () -> T): T = try {
    work()
  } catch (e: KeyPermanentlyInvalidatedException) {
    throw PhoneKeyInvalidatedException()
  }

  private fun saved(file: File = this.file): Saved? {
    if (!file.exists()) return null
    val bytes = file.readBytes()
    if (bytes.size != ID_BYTES + PUBKEY_BYTES + IV_BYTES + SEALED_BYTES) return null
    val saved = ByteBuffer.wrap(bytes)
    fun next(size: Int) = ByteArray(size).also { saved.get(it) }
    return Saved(next(ID_BYTES), next(PUBKEY_BYTES), next(IV_BYTES), next(SEALED_BYTES))
  }

  /** Written whole and synced, then moved over the old one and the move synced, as StoreKey does. */
  private fun save(saved: Saved) {
    if (saved.iv.size != IV_BYTES || saved.sealed.size != SEALED_BYTES) {
      throw IOException("the Keystore sealed the phone key's secret in another shape")
    }
    val next = File(folder, "${file.name}.new")
    FileOutputStream(next).use {
      it.write(saved.credentialId + saved.pubkey + saved.iv + saved.sealed)
      it.fd.sync()
    }
    if (!next.renameTo(file)) throw IOException("could not save the phone key")
    // The key is saved once moved: a failed sync of the move leaves it to the phone.
    runCatching {
      val moved = Os.open(folder.path, OsConstants.O_RDONLY, 0)
      try {
        Os.fsync(moved)
      } finally {
        Os.close(moved)
      }
    }
  }

  /**
   * The phone keys' Keystore entries that no slot's file names: a replaced key's, or a failed
   * delete's. None while the folder can't be listed.
   */
  private fun unkept(): List<String> {
    val files = folder.list()?.toList() ?: return emptyList()
    val kept = PhoneKeySlot.kept(files).flatMap { slot ->
      val saved = saved(File(folder, slot.file)) ?: return@flatMap emptyList()
      listOf(signer(saved.credentialId), sealer(saved.credentialId))
    }
    return keystore().aliases().toList().filter { it.startsWith(PREFIX) && it !in kept }
  }

  private fun signer(id: ByteArray) = PREFIX + id.base64url()

  private fun sealer(id: ByteArray) = PREFIX + id.base64url() + ".seal"

  /** A coordinate as 32 bytes: without the sign byte `BigInteger` may add, padded when short. */
  private fun coordinate(value: BigInteger): ByteArray {
    val bytes = value.toByteArray().takeLast(32).toByteArray()
    return ByteArray(32 - bytes.size) + bytes
  }

  private fun keystore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
}
