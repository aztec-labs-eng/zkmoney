package money.zk.walletengine

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.system.Os
import android.system.OsConstants
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.spec.MGF1ParameterSpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

/** How a check of the person's fingerprint or face ended. */
internal enum class UnlockCheck {
  PASSED,
  /** No answer: the person closed the sheet, it timed out, or Android closed the app's screen. */
  CANCELLED,
  /** The person chose their passkey. */
  FALLBACK,
  /** The phone can't check now: none is set up, or too many tries failed. */
  UNAVAILABLE,
}

/** What opening the kept account gives the app. */
internal sealed interface KeptOpening {
  data class Record(val record: String) : KeptOpening
  /** None is kept: the app asks for the passkey. */
  data object None : KeptOpening
  /** The check ended with no answer: the app offers it again beside the passkey. */
  data object Cancelled : KeptOpening
  /** The person chose their passkey: the app asks for it. */
  data object Fallback : KeptOpening
  /** The record no longer opens and is gone: the person signs in once with their passkey. */
  data object Invalidated : KeptOpening
}

/** Where the kept account rests: sealed by the Keystore on a phone (`KeystoreVault`), memory in a test. */
internal interface KeptAccountVault {
  /** Something is saved, readable or not. */
  fun exists(): Boolean
  /**
   * The cipher that opens the saved record once a check of the person's fingerprint or face passed
   * on it. Null when the Keystore no longer opens it: a fingerprint or face was added or removed.
   */
  fun opener(): Cipher?
  /** The record `opener`'s cipher opens, after the check passed on it. Null when it opens nothing. */
  fun open(opener: Cipher): ByteArray?
  /** Saves `data` in place of anything saved before, for the fingerprints and faces set up now alone. */
  fun write(data: ByteArray)
  fun delete()
}

/**
 * The signed-in account's key, so a launch opens the account with a fingerprint or face instead of
 * its passkey (internal-docs/mobile/android.md, "Where keys rest"). The page hands the record over after a
 * sign-in and the module hands it back to the page at the next launch, so the app's JavaScript
 * never holds it. It is kept only while the phone has a strong fingerprint or face set up: `ready`
 * is asked before each read and each write, and a phone that lost it loses the record. Android
 * deletes it on uninstall and on clear data, and it enters no backup or transfer.
 */
internal class KeptAccount(private val vault: KeptAccountVault, private val ready: () -> Boolean) {
  companion object {
    @Volatile private var shared: KeptAccount? = null

    /** The phone's, over the Keystore and its strong fingerprints and faces. */
    fun shared(context: Context): KeptAccount = shared ?: synchronized(this) {
      shared ?: run {
        val app = context.applicationContext
        KeptAccount(KeystoreVault(app)) { UnlockMethod.ready(app) }.also { shared = it }
      }
    }

    /** The passkey the record names, base64url: it signs the account's payments. */
    fun credential(record: String): String? =
      runCatching { JSONObject(record).optString("credentialId") }.getOrNull()?.takeIf { it.isNotEmpty() }
  }

  /** Whether the phone keeps an account it can open now, which the app asks at launch before any passkey sheet. */
  @Synchronized
  fun keeps(): Boolean {
    if (!vault.exists()) return false
    if (ready()) return true
    runCatching { vault.delete() }
    return false
  }

  /**
   * Asks `check` for the person's fingerprint or face on the record's cipher, and gives the record
   * as the page wrote it. A record that opens no more is deleted, so the person's passkey keeps it
   * again at their next sign-in.
   */
  suspend fun open(check: suspend (Cipher) -> UnlockCheck): KeptOpening {
    val opener = synchronized(this) {
      if (!keeps()) return KeptOpening.None
      vault.opener() ?: return forgetting(KeptOpening.Invalidated)
    }
    return when (check(opener)) {
      UnlockCheck.PASSED -> synchronized(this) {
        vault.open(opener)?.let { KeptOpening.Record(String(it, Charsets.UTF_8)) }
          ?: forgetting(KeptOpening.Invalidated)
      }
      UnlockCheck.CANCELLED -> KeptOpening.Cancelled
      UnlockCheck.FALLBACK -> KeptOpening.Fallback
      UnlockCheck.UNAVAILABLE -> forgetting(KeptOpening.None)
    }
  }

  /** Keeps `record` in place of any other. Throws on a phone with no strong fingerprint or face, which keeps none. */
  @Synchronized
  fun keep(record: String) {
    if (!ready()) {
      vault.delete()
      throw IllegalStateException("the phone has no fingerprint or face set up")
    }
    vault.write(record.toByteArray(Charsets.UTF_8))
  }

  @Synchronized
  fun forget() = vault.delete()

  private fun forgetting(opening: KeptOpening): KeptOpening = synchronized(this) {
    vault.delete()
    opening
  }
}

/**
 * The record in `no_backup/`, sealed with a fresh AES key that an RSA key pair of the Android
 * Keystore wraps. The pair never leaves this phone, sits in StrongBox where the phone has one, and
 * its private key opens only after a check of a strong fingerprint or face, each time, while the
 * phone is unlocked. Android makes it unusable when a fingerprint or face is added or all are
 * removed. Sealing needs only the public key, so keeping the record asks the person nothing.
 */
internal class KeystoreVault(private val context: Context) : KeptAccountVault {
  private companion object {
    const val ALIAS = "zkm-kept-account-wrap"
    /** The key and the file of the record that opened without a check. */
    const val OLD_ALIAS = "zkm-kept-account"
    const val OLD_FILE = "kept-account"
    const val WRAP = "RSA/ECB/OAEPPadding"
    const val SEAL = "AES/GCM/NoPadding"
    const val IV_BYTES = 12
    const val TAG_BITS = 128
    /** The Keystore takes SHA-1 alone for MGF1 before Android 14, and the phone's own provider must match it. */
    val OAEP = OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT)
  }

  private val folder = context.noBackupFilesDir
  private val file = File(folder, "kept-account-wrapped")

  init {
    // The record an earlier build kept opens without a check: it goes before anything reads.
    val old = File(folder, OLD_FILE)
    if (old.exists()) {
      old.delete()
      runCatching { keystore().deleteEntry(OLD_ALIAS) }
    }
  }

  override fun exists() = file.exists()

  override fun opener(): Cipher? {
    val key = keystore().getKey(ALIAS, null) as? PrivateKey ?: return null
    return try {
      Cipher.getInstance(WRAP).apply { init(Cipher.DECRYPT_MODE, key, OAEP) }
    } catch (e: KeyPermanentlyInvalidatedException) {
      null
    }
  }

  override fun open(opener: Cipher): ByteArray? {
    if (!file.exists()) return null
    return try {
      val saved = ByteBuffer.wrap(file.readBytes())
      val wrapped = ByteArray(saved.short.toInt()).also { saved.get(it) }
      val iv = ByteArray(IV_BYTES).also { saved.get(it) }
      val sealed = ByteArray(saved.remaining()).also { saved.get(it) }
      val secret = opener.doFinal(wrapped)
      try {
        Cipher.getInstance(SEAL).run {
          init(Cipher.DECRYPT_MODE, SecretKeySpec(secret, "AES"), GCMParameterSpec(TAG_BITS, iv))
          doFinal(sealed)
        }
      } finally {
        secret.fill(0)
      }
    } catch (e: GeneralSecurityException) {
      null
    } catch (e: RuntimeException) {
      // A file cut short, or one an older build wrote.
      null
    }
  }

  override fun write(data: ByteArray) {
    val public = KeyFactory.getInstance("RSA")
      .generatePublic(X509EncodedKeySpec(wrapKey().encoded))
    val random = SecureRandom()
    val secret = ByteArray(32).also(random::nextBytes)
    val iv = ByteArray(IV_BYTES).also(random::nextBytes)
    val saved = try {
      val wrapped = Cipher.getInstance(WRAP).run {
        init(Cipher.ENCRYPT_MODE, public, OAEP)
        doFinal(secret)
      }
      val sealed = Cipher.getInstance(SEAL).run {
        init(Cipher.ENCRYPT_MODE, SecretKeySpec(secret, "AES"), GCMParameterSpec(TAG_BITS, iv))
        doFinal(data)
      }
      ByteBuffer.allocate(2 + wrapped.size + iv.size + sealed.size)
        .putShort(wrapped.size.toShort()).put(wrapped).put(iv).put(sealed).array()
    } finally {
      secret.fill(0)
    }
    // Written whole and synced, then moved over the old one and the move synced, as the store key.
    val next = File(folder, "${file.name}.new")
    FileOutputStream(next).use {
      it.write(saved)
      it.fd.sync()
    }
    if (!next.renameTo(file)) throw IOException("could not save the kept account")
    val moved = Os.open(folder.path, OsConstants.O_RDONLY, 0)
    try {
      Os.fsync(moved)
    } finally {
      Os.close(moved)
    }
  }

  override fun delete() {
    // The pair goes first: without it no check opens the record, even when the file stays.
    keystore().deleteEntry(ALIAS)
    if (file.exists() && !file.delete()) throw IOException("could not delete the kept account")
  }

  /**
   * The public key of a pair whose private key still opens, made again when Android made the last
   * one unusable: a record sealed for a pair that no check opens could never be read.
   */
  private fun wrapKey(): java.security.PublicKey {
    val keystore = keystore()
    if (opener() == null) keystore.deleteEntry(ALIAS)
    keystore.getCertificate(ALIAS)?.let { return it.publicKey }
    val strongBox = context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
    if (strongBox) {
      try {
        return generate(strongBox = true)
      } catch (e: StrongBoxUnavailableException) {
        // The phone names StrongBox and has none to give: the TEE keeps the pair.
      }
    }
    return generate(strongBox = false)
  }

  private fun generate(strongBox: Boolean): java.security.PublicKey =
    KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore").run {
      val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_DECRYPT)
        .setKeySize(2048)
        .setDigests(KeyProperties.DIGEST_SHA256)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
        .setUserAuthenticationRequired(true)
        .setInvalidatedByBiometricEnrollment(true)
        .setUnlockedDeviceRequired(true)
        .setIsStrongBoxBacked(strongBox)
      // A check on each use, of a strong fingerprint or face alone.
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
      } else {
        @Suppress("DEPRECATION")
        spec.setUserAuthenticationValidityDurationSeconds(-1)
      }
      initialize(spec.build())
      generateKeyPair().public
    }

  private fun keystore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
}

/** How this phone checks its owner, for the app's words: null on a phone with no fingerprint or face sensor. */
internal object UnlockMethod {
  fun ready(context: Context) =
    BiometricManager.from(context).canAuthenticate(BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS

  fun current(context: Context): Map<String, Any>? {
    val answer = BiometricManager.from(context).canAuthenticate(BIOMETRIC_STRONG)
    if (answer == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE) return null
    return mapOf("kind" to "biometrics", "ready" to (answer == BiometricManager.BIOMETRIC_SUCCESS))
  }
}
