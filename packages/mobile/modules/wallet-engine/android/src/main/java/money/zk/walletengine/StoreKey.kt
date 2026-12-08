package money.zk.walletengine

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The key the wallet page encrypts its two databases with: 32 random bytes, kept in `no_backup/`
 * wrapped by an AES key of the Android Keystore. The Keystore key never leaves this phone and
 * never enters a backup or a transfer, and Android deletes it on uninstall and on clear data. A
 * copy of the databases anywhere else is ciphertext that nothing reads, which the page deletes
 * before it syncs again (internal-docs/mobile/android.md, "Where keys rest"). Used on the main thread only.
 */
internal class StoreKey(context: Context) {
  private companion object {
    const val ALIAS = "zkm-store-wrap"
    const val TRANSFORMATION = "AES/GCM/NoPadding"
    const val IV_BYTES = 12
    const val TAG_BITS = 128
  }

  private val folder = context.noBackupFilesDir
  private val file = File(folder, "store-key")

  /**
   * The key as hex, made on the first read. It is made again when the saved one is gone or the
   * Keystore no longer opens it; any other failure throws, so a passing fault never replaces a key
   * that still reads the page's data.
   */
  fun read(): String = (unwrap() ?: make()).joinToString("") { "%02x".format(it) }

  /** Deletes the key, so whatever the databases held under it can never be read again. */
  fun forget() {
    if (file.exists() && !file.delete()) throw IOException("could not delete the store key")
    keystore().deleteEntry(ALIAS)
  }

  /** The saved key, or null when there is none to open. */
  private fun unwrap(): ByteArray? {
    if (!file.exists()) return null
    val wrap = keystore().getKey(ALIAS, null) as? SecretKey ?: return null
    val saved = file.readBytes()
    if (saved.size <= IV_BYTES) return null
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, wrap, GCMParameterSpec(TAG_BITS, saved, 0, IV_BYTES))
    return try {
      cipher.doFinal(saved, IV_BYTES, saved.size - IV_BYTES)
    } catch (e: AEADBadTagException) {
      null
    }
  }

  private fun make(): ByteArray {
    val key = ByteArray(32).also(SecureRandom()::nextBytes)
    val wrap = keystore().getKey(ALIAS, null) as? SecretKey ?: generate()
    // The Keystore picks the IV, which is saved ahead of the wrapped key.
    val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, wrap) }
    val saved = cipher.iv + cipher.doFinal(key)
    // Written whole and synced, then moved over the old one and the move synced, so a crash or a
    // power loss leaves one key or the other, and the page saves nothing under a key not on disk.
    val next = File(folder, "${file.name}.new")
    FileOutputStream(next).use {
      it.write(saved)
      it.fd.sync()
    }
    if (!next.renameTo(file)) throw IOException("could not save the store key")
    val moved = Os.open(folder.path, OsConstants.O_RDONLY, 0)
    try {
      Os.fsync(moved)
    } finally {
      Os.close(moved)
    }
    return key
  }

  /**
   * A new wrapping key. It needs no lock-screen authentication: the page reads the key at each
   * boot, also while the phone is locked, and a key bound to a fingerprint is lost when a new one
   * is enrolled.
   */
  private fun generate(): SecretKey =
    KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(
        KeyGenParameterSpec.Builder(
          ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
          .setKeySize(256)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .build(),
      )
      generateKey()
    }

  private fun keystore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
}
