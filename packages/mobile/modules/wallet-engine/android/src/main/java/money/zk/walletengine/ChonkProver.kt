package money.zk.walletengine

import android.content.Context
import android.os.StatFs
import android.os.SystemClock
import android.system.Os
import android.util.Log
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import kotlinx.coroutines.suspendCancellableCoroutine

/** The native prover's entry points, in `libzkm_prover_v6.so` (packages/mobile-prover). */
internal object ZkmProverV6 {
  /** Null when the proof was written, else the reason it was not. */
  @JvmStatic external fun prove(
    inputsPath: String,
    outDir: String,
    crsDir: String,
    lowMemory: Boolean,
  ): String?

  /** Adds one step to a streamed proof. Null on success, else the reason, which ends the proof. */
  @JvmStatic external fun step(stepPath: String, crsDir: String, first: Boolean): String?

  /** Proves a streamed proof's steps into `outDir`, and ends it. Null on success, else the reason. */
  @JvmStatic external fun finish(outDir: String): String?
}

/**
 * Makes a transaction's Chonk proof with the app's own barretenberg, in this process
 * (internal-docs/mobile/README.md, "Proving").
 */
internal object ChonkProver {
  /** The proof in the two forms the page's `NativeProof` names. */
  class Proof(val fields: ByteArray, val compressed: ByteArray)

  /** Which check failed, for the log: the reason's words may quote an input, the step never does. */
  private class Failed(val step: String, reason: String) : Exception(reason)

  /** The page's name for the handler that makes proofs of this Aztec version. */
  const val HANDLER = "zkmProverV6"

  /** The figure is provisional (internal-docs/mobile/README.md, "Proving"). */
  private const val LOW_MEMORY_FREE_BYTES = 1L shl 30

  /** The CRS file the app ships, named as barretenberg names it in its CRS folder. */
  private const val SEED = "bn254_g1_compressed.dat"

  /** Whether the app was built with the prover: `pnpm prover:sync` copies it in. */
  val available: Boolean by lazy {
    try {
      System.loadLibrary("zkm_prover_v6")
      Log.i(TAG, "native prover v6 loaded")
      true
    } catch (e: UnsatisfiedLinkError) {
      Log.i(TAG, "no native prover v6, so the page proves with bb.js: ${e.message}")
      false
    }
  }

  /**
   * Normal mode on every phone: barretenberg 6.0.0's low memory mode takes as much memory as normal
   * mode, and more time (internal-docs/mobile/native-prover.md, "Parity test"). A debug build takes
   * `--ez ZKMProverLowMemory true` on the launch intent instead. Streamed proofs take normal mode,
   * so the page proves in one go while low memory mode is on.
   */
  fun lowMemory(context: Context, launch: android.content.Intent?): Boolean =
    WalletEngineModule.debuggable(context) &&
      launch?.getBooleanExtra("ZKMProverLowMemory", false) == true

  /** Each proof's steps, for as long as it runs, out of the app's backups. */
  private fun work(context: Context) = File(context.noBackupFilesDir, "zkm-prover")
  private fun crs(context: Context) = File(context.cacheDir, "zkm-prover-v6-crs")

  /** Deletes the steps of a proof that a killed app left behind. */
  fun clear(context: Context) {
    work(context).deleteRecursively()
  }

  /**
   * Proves `steps`, which the page's `serializePrivateExecutionSteps` wrote. `zkm_prove_v6` runs
   * one proof at a time.
   */
  suspend fun prove(context: Context, launch: android.content.Intent?, steps: ByteArray): Proof {
    val low = lowMemory(context, launch)
    return suspendCancellableCoroutine { continuation ->
      proverThread { continuation.resumeWith(runCatching { proveLogged(context, steps, low) }) }.start()
    }
  }

  /** A thread the runtime makes has about 1 MB of stack. Barretenberg's command line proves on 8. */
  private fun proverThread(body: Runnable) = Thread(null, body, "zkm-prover", 8L shl 20)

  /** A release build logs how each proof went, as iOS does, and never what it proved. */
  private fun proveLogged(context: Context, steps: ByteArray, low: Boolean): Proof {
    val mode = if (low) "low" else "normal"
    val crs = crs(context).apply { mkdirs() }
    seed(context, crs)
    val held = files(crs)
    Log.i(TAG, "proof started, $mode memory mode")
    val started = SystemClock.elapsedRealtime()
    val made = runCatching { proveNow(context, crs, steps, low) }
    val seconds = String.format(Locale.ROOT, "%.2f", (SystemClock.elapsedRealtime() - started) / 1000.0)
    val fetched = files(crs).filter { (name, size) -> held[name] != size }.values
    val crsLine = "CRS downloaded ${fetched.size} files, ${fetched.sum()} bytes"
    made.onSuccess { proof ->
      Log.i(
        TAG,
        "proof ok in $seconds s, $mode memory mode, ${proof.fields.size} bytes, " +
          "${proof.compressed.size} compressed, $crsLine",
      )
    }.onFailure { error ->
      // The reason is the library's free text, which could quote an input.
      val reason = if (WalletEngineModule.debuggable(context)) ": ${error.message}" else ""
      val step = (error as? Failed)?.step ?: "files"
      Log.w(TAG, "proof failed at $step in $seconds s, $mode memory mode, $crsLine$reason")
    }
    return made.getOrThrow()
  }

  private fun proveNow(context: Context, crs: File, steps: ByteArray, low: Boolean): Proof {
    if (low) {
      // Low memory mode writes its files under TMPDIR, which Android leaves unset for an app.
      val temp = File(context.cacheDir, "zkm-prover-tmp").apply { mkdirs() }
      Os.setenv("TMPDIR", temp.path, true)
      if (StatFs(temp.path).availableBytes < LOW_MEMORY_FREE_BYTES) {
        throw Failed("free storage", "too little free storage for a low memory proof")
      }
    }
    val run = File(work(context), UUID.randomUUID().toString()).apply { mkdirs() }
    try {
      val inputs = File(run, "steps.msgpack").apply { writeBytes(steps) }
      val out = File(run, "out")
      ZkmProverV6.prove(inputs.path, out.path, crs.path, low)?.let { throw Failed("framework", it) }
      return readProof(out)
    } finally {
      run.deleteRecursively()
    }
  }

  /**
   * Copies the app's CRS into the folder, once, so the first proof downloads none. Barretenberg
   * reads this file before it downloads, and replaces it when a proof needs more points.
   */
  private fun seed(context: Context, crs: File) {
    val file = File(crs, SEED)
    if (file.exists()) return
    // A copy cut short holds fewer points, so barretenberg downloads them as it would without one.
    runCatching {
      context.assets.open("${crs.name}/$SEED").use { input ->
        file.outputStream().use { input.copyTo(it) }
      }
    }
  }

  /** Runs a streamed proof's steps and its finish one at a time, in the order they were sent. */
  private val streamThread = Executors.newSingleThreadExecutor { proverThread(it) }

  /** The open streamed proof's folder, and when its first step arrived. Only `streamThread` touches them. */
  private var streamFolder: File? = null
  private var streamStarted = 0L

  /** Adds one step, which the page's `serializePrivateExecutionSteps` wrote as a list of one. */
  suspend fun step(context: Context, step: ByteArray, first: Boolean): Unit = onStreamThread {
    val crs = crs(context)
    if (first) {
      streamFolder?.deleteRecursively()
      streamFolder = File(work(context), UUID.randomUUID().toString()).apply { mkdirs() }
      streamStarted = SystemClock.elapsedRealtime()
      seed(context, crs.apply { mkdirs() })
      Log.i(TAG, "streamed proof started")
    }
    val folder = streamFolder ?: throw Failed("stream", "no streamed proof is open")
    try {
      val file = File(folder, "step.msgpack").apply { writeBytes(step) }
      val reason = ZkmProverV6.step(file.path, crs.path, first)
      file.delete()
      if (reason != null) throw Failed("stream step", reason)
    } catch (e: Exception) {
      // A failed step ends the streamed proof, as it does in the library.
      streamFolder = null
      folder.deleteRecursively()
      throw e
    }
  }

  /** Proves the streamed steps, after every step sent before this call. */
  suspend fun finish(context: Context): Proof = onStreamThread {
    val folder = streamFolder ?: throw Failed("stream", "no streamed proof is open")
    streamFolder = null
    try {
      val started = SystemClock.elapsedRealtime()
      val out = File(folder, "out")
      ZkmProverV6.finish(out.path)?.let { throw Failed("stream finish", it) }
      val now = SystemClock.elapsedRealtime()
      Log.i(
        TAG,
        String.format(
          Locale.ROOT,
          "streamed proof ok, finish took %.2f s, %.2f s since the first step",
          (now - started) / 1000.0,
          (now - streamStarted) / 1000.0,
        ),
      )
      readProof(out)
    } finally {
      folder.deleteRecursively()
    }
  }

  /** Runs `body` on `streamThread`, after every streamed message before it, and logs a failure. */
  private suspend fun <T> onStreamThread(body: () -> T): T = suspendCancellableCoroutine { continuation ->
    streamThread.execute {
      val result = runCatching(body)
      result.exceptionOrNull()?.let { Log.w(TAG, "streamed proof failed at ${(it as? Failed)?.step ?: "files"}") }
      continuation.resumeWith(result)
    }
  }

  /** The proof the library wrote to `out`, in its two forms. */
  private fun readProof(out: File) =
    Proof(File(out, "proof").readBytes(), File(out, "proof.compressed").readBytes())

  /** The CRS folder's files by name, with their sizes. */
  private fun files(folder: File): Map<String, Long> =
    folder.listFiles().orEmpty().filter { it.isFile }.associate { it.name to it.length() }
}
