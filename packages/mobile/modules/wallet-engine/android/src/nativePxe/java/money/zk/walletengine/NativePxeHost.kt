package money.zk.walletengine

import android.content.Context
import android.os.SystemClock
import android.util.Log
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import money.zk.nativepxe.NativePxe
import money.zk.nativepxe.NativePxeConfig
import money.zk.nativepxe.NativePxeException
import money.zk.nativepxe.openNativePxe
import org.json.JSONObject

/**
 * The app's aztec-rs PXE, which the page calls in place of its own (internal-docs/mobile/native-pxe.md).
 * Its store sits beside the page's, encrypted with the same store key. The build has it when
 * native-pxe/build-android.sh built it in; src/noNativePxe has the stand-in for a build without.
 */
internal object NativePxeHost {
  /** The page's name for the handler, by Aztec major. */
  const val HANDLER = "zkmPxeV6"

  /** The artifact bundle in the app's assets, which the PXE reads as files. */
  private const val ARTIFACTS = "native-pxe-artifacts"

  /** Whether this phone loads the library: the build carries it for arm64-v8a and x86_64 only. */
  val available: Boolean by lazy {
    try {
      System.loadLibrary("native_pxe")
      Log.i(TAG, "native PXE loaded")
      true
    } catch (e: UnsatisfiedLinkError) {
      Log.i(TAG, "no native PXE, so the page runs its own: ${e.message}")
      false
    }
  }

  /** The reason the PXE gave, which the page throws as the TypeScript PXE would. */
  private class Failed(reason: String) : Exception(reason)

  /** Serializes opening and stopping, so a call never meets a PXE half open. */
  private val lock = Mutex()
  /** The open PXE, and the options the page opened it with. */
  private var current: Pair<String, NativePxe>? = null

  /** One store folder per rollup, out of the app's backups. */
  private fun root(context: Context) = File(context.noBackupFilesDir, "native-pxe")
  /** barretenberg's CRS, which the first proof downloads. */
  private fun crs(context: Context) = File(context.cacheDir, "native-pxe-crs")

  /** Opens the PXE the page asks for, or keeps the one open with the same options. */
  suspend fun open(context: Context, storeKey: StoreKey, options: String) {
    lock.withLock {
      if (current?.first == options) return
      stopOpen()
      current = options to openNew(context, storeKey, options)
    }
  }

  /** Runs one of the page's PXE calls and returns its result as JSON text. */
  suspend fun call(method: String, args: String): String {
    if (method == "stop") {
      stop()
      return "null"
    }
    val pxe = lock.withLock { current?.second } ?: throw Failed("the app's PXE is not open")
    val started = SystemClock.elapsedRealtime()
    return try {
      pxe.call(method, args).also {
        Log.i(TAG, "PXE $method in ${SystemClock.elapsedRealtime() - started} ms")
      }
    } catch (e: NativePxeException.Failed) {
      // Only the method's name: the reason may quote an argument.
      Log.w(TAG, "PXE $method failed")
      throw Failed(e.reason)
    }
  }

  /** Stops the open PXE, which closes its store. */
  suspend fun stop() = lock.withLock { stopOpen() }

  /** Deletes every PXE store, once the page has forgotten the store key that opens them. */
  suspend fun remove(context: Context) {
    stop()
    withContext(Dispatchers.IO) { root(context).deleteRecursively() }
  }

  private suspend fun stopOpen() {
    val open = current ?: return
    current = null
    runCatching { open.second.stop() }
    open.second.close()
  }

  private suspend fun openNew(context: Context, storeKey: StoreKey, json: String): NativePxe {
    val options = JSONObject(json)
    val rollup = options.getString("rollupAddress").lowercase()
    // The Keystore and the asset copy are slow for the main thread.
    val (folder, artifacts, key) = withContext(Dispatchers.IO) {
      Triple(File(root(context), rollup).apply { mkdirs() }, artifacts(context), storeKey.read())
    }
    val config = NativePxeConfig(
      nodeUrl = options.getString("nodeUrl"),
      nodeApiKey = options.optString("nodeApiKey").takeIf { it.isNotEmpty() },
      dataDirectory = folder.path,
      storeKey = key.chunked(2).map { it.toInt(16).toByte() }.toByteArray(),
      artifactsDirectory = artifacts.path,
      crsDirectory = crs(context).apply { mkdirs() }.path,
      crsBundleDirectory = null,
      proverEnabled = options.getBoolean("proverEnabled"),
      l1ChainId = options.getLong("l1ChainId").toULong(),
      rollupVersion = options.getLong("rollupVersion").toULong(),
    )
    return try {
      openNativePxe(config)
    } catch (e: NativePxeException.Failed) {
      Log.w(TAG, "the PXE did not open")
      throw Failed(e.reason)
    }
  }

  /** The artifact bundle as files, copied out of the app's assets once per install or update. */
  private fun artifacts(context: Context): File {
    val to = File(context.noBackupFilesDir, ARTIFACTS)
    val stamp = File(to, ".installed")
    val installed = context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime.toString()
    if (stamp.isFile && stamp.readText() == installed) return to
    to.deleteRecursively()
    copyAsset(context, ARTIFACTS, to)
    stamp.writeText(installed)
    return to
  }

  private fun copyAsset(context: Context, path: String, to: File) {
    val children = context.assets.list(path).orEmpty()
    if (children.isEmpty()) {
      to.parentFile?.mkdirs()
      context.assets.open(path).use { input -> to.outputStream().use { input.copyTo(it) } }
      return
    }
    to.mkdirs()
    for (child in children) copyAsset(context, "$path/$child", File(to, child))
  }
}
