package money.zk.walletengine

import android.app.KeyguardManager
import android.content.Context
import android.content.pm.PackageManager
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/** Where the kept account rests: sealed by the Keystore on a phone (`KeystoreVault`), memory in a test. */
internal interface KeptAccountVault {
  /** Something is saved, readable or not. */
  fun exists(): Boolean
  /** The saved record, or null when none is saved or the Keystore no longer opens it. */
  fun read(): ByteArray?
  /** Saves `data` in place of anything saved before. */
  fun write(data: ByteArray)
  fun delete()
}

/**
 * The signed-in account's key, so a launch opens the account without its passkey
 * (docs/mobile/android.md, "Where keys rest"). The page hands the record over after a sign-in and
 * the module hands it back to the page at the next launch, so the app's JavaScript never holds it.
 * It is kept only while the phone has a screen lock: `secure` is asked before each read and each
 * write, and a phone that lost its lock loses the record. Android deletes it on uninstall and on
 * clear data, and it enters no backup or transfer.
 */
internal class KeptAccount(private val vault: KeptAccountVault, private val secure: () -> Boolean) {
  companion object {
    @Volatile private var shared: KeptAccount? = null

    /** The phone's, over the Keystore and the lock screen. */
    fun shared(context: Context): KeptAccount = shared ?: synchronized(this) {
      shared ?: run {
        val app = context.applicationContext
        val keyguard = app.getSystemService(KeyguardManager::class.java)
        KeptAccount(KeystoreVault(app)) { keyguard.isDeviceSecure }.also { shared = it }
      }
    }

    /** The passkey the record names, base64url: it signs the account's payments. */
    fun credential(record: String): String? =
      runCatching { JSONObject(record).optString("credentialId") }.getOrNull()?.takeIf { it.isNotEmpty() }
  }

  /** Whether the phone keeps an account, which the app asks at launch before any passkey sheet. */
  @Synchronized
  fun keeps(): Boolean {
    if (!vault.exists()) return false
    if (secure()) return true
    runCatching { vault.delete() }
    return false
  }

  /** The record as the page wrote it, or null: none kept, the screen lock removed, or unreadable. */
  @Synchronized
  fun read(): String? {
    if (!keeps()) return null
    val data = vault.read() ?: run {
      vault.delete()
      return null
    }
    return String(data, Charsets.UTF_8)
  }

  /** Keeps `record` in place of any other. Throws on a phone with no screen lock, which keeps none. */
  @Synchronized
  fun keep(record: String) {
    if (!secure()) {
      vault.delete()
      throw IllegalStateException("the phone has no screen lock")
    }
    vault.write(record.toByteArray(Charsets.UTF_8))
  }

  @Synchronized
  fun forget() = vault.delete()
}

/**
 * The record in `no_backup/`, sealed by an AES key of the Android Keystore that never leaves this
 * phone, in StrongBox where the phone has one. The key opens only while the phone is unlocked.
 */
internal class KeystoreVault(private val context: Context) : KeptAccountVault {
  private companion object {
    const val ALIAS = "zkm-kept-account"
    const val TRANSFORMATION = "AES/GCM/NoPadding"
    const val IV_BYTES = 12
    const val TAG_BITS = 128
  }

  private val folder = context.noBackupFilesDir
  private val file = File(folder, "kept-account")

  override fun exists() = file.exists()

  override fun read(): ByteArray? {
    if (!file.exists()) return null
    val seal = keystore().getKey(ALIAS, null) as? SecretKey ?: return null
    val saved = file.readBytes()
    if (saved.size <= IV_BYTES) return null
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, seal, GCMParameterSpec(TAG_BITS, saved, 0, IV_BYTES))
    return try {
      cipher.doFinal(saved, IV_BYTES, saved.size - IV_BYTES)
    } catch (e: AEADBadTagException) {
      null
    }
  }

  override fun write(data: ByteArray) {
    val seal = keystore().getKey(ALIAS, null) as? SecretKey ?: generate()
    // The Keystore picks the IV, which is saved ahead of the sealed record.
    val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, seal) }
    val saved = cipher.iv + cipher.doFinal(data)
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
    if (file.exists() && !file.delete()) throw IOException("could not delete the kept account")
    keystore().deleteEntry(ALIAS)
  }

  /** A new sealing key, in StrongBox when the phone has one. It needs no lock-screen authentication. */
  private fun generate(): SecretKey {
    val strongBox = context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
    if (strongBox) {
      try {
        return generate(strongBox = true)
      } catch (e: StrongBoxUnavailableException) {
        // The phone names StrongBox and has none to give: the TEE keeps the key.
      }
    }
    return generate(strongBox = false)
  }

  private fun generate(strongBox: Boolean): SecretKey =
    KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(
        KeyGenParameterSpec.Builder(
          ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
          .setKeySize(256)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setUnlockedDeviceRequired(true)
          .setIsStrongBoxBacked(strongBox)
          .build(),
      )
      generateKey()
    }

  private fun keystore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
}
