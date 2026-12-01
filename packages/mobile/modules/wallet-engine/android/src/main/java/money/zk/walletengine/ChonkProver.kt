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
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

/** The native prover's one entry point, in `libzkm_prover_v6.so` (packages/mobile-prover). */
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

  /** Proves a streamed proof's steps into `outDir`. Null on success, else the reason. */
  @JvmStatic external fun finish(outDir: String): String?
}

/**
 * Makes a transaction's Chonk proof with the app's own barretenberg, in this process
 * (docs/mobile/README.md, "Proving").
 */
internal object ChonkProver {
  /** The proof in the two forms the page's `NativeProof` names. */
  class Proof(val fields: ByteArray, val compressed: ByteArray)

  /** Which check failed, for the log: the reason's words may quote an input, the step never does. */
  private class Failed(val step: String, reason: String) : Exception(reason)

  /** The page's name for the handler that makes proofs of this Aztec version. */
  const val HANDLER = "zkmProverV6"

  /** The figure is provisional (docs/mobile/README.md, "Proving"). */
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
   * mode, and more time (docs/mobile/native-prover.md, "Parity test"). A debug build takes
   * `--ez ZKMProverLowMemory true` on the launch intent instead.
   */
  private fun lowMemory(context: Context, launch: android.content.Intent?): Boolean =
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
      // A thread the runtime makes has about 1 MB of stack; barretenberg's command line proves on 8.
      Thread(null, {
        runCatching { proveLogged(context, steps, low) }
          .onSuccess { continuation.resume(it) }
          .onFailure { continuation.resumeWithException(it) }
      }, "zkm-prover", 8L shl 20).start()
    }
  }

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
      return Proof(File(out, "proof").readBytes(), File(out, "proof.compressed").readBytes())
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

  /**
   * A streamed proof's steps and its finish run in order on this thread, with the stack that
   * barretenberg proves on, while the page makes the next steps.
   */
  private val streamThread = Executors.newSingleThreadExecutor { Thread(null, it, "zkm-prover", 8L shl 20) }

  /** The open streamed proof's folder, and when its first step arrived. Only `streamThread` touches them. */
  private var streamed: File? = null
  private var streamedSince = 0L

  /** Adds one step, which the page's `serializePrivateExecutionSteps` wrote as a list of one. */
  suspend fun step(context: Context, step: ByteArray, first: Boolean) = onStream {
    if (first) {
      streamed?.deleteRecursively()
      streamed = File(work(context), UUID.randomUUID().toString()).apply { mkdirs() }
      streamedSince = SystemClock.elapsedRealtime()
      seed(context, crs(context).apply { mkdirs() })
      Log.i(TAG, "streamed proof started")
    }
    val run = streamed ?: throw Failed("stream", "no streamed proof is open")
    val file = File(run, "step.msgpack").apply { writeBytes(step) }
    try {
      ZkmProverV6.step(file.path, crs(context).path, first)?.let {
        streamed = null
        run.deleteRecursively()
        Log.w(TAG, "streamed proof failed at a step")
        throw Failed("stream step", it)
      }
    } finally {
      file.delete()
    }
  }

  /** Proves the streamed steps, after every step sent before this call. */
  suspend fun finish(context: Context): Proof = onStream {
    val run = streamed ?: throw Failed("stream", "no streamed proof is open")
    streamed = null
    try {
      val started = SystemClock.elapsedRealtime()
      val out = File(run, "out")
      ZkmProverV6.finish(out.path)?.let {
        Log.w(TAG, "streamed proof failed at finish")
        throw Failed("framework", it)
      }
      val now = SystemClock.elapsedRealtime()
      Log.i(
        TAG,
        String.format(
          Locale.ROOT,
          "streamed proof ok, finish took %.2f s, %.2f s since the first step",
          (now - started) / 1000.0,
          (now - streamedSince) / 1000.0,
        ),
      )
      Proof(File(out, "proof").readBytes(), File(out, "proof.compressed").readBytes())
    } finally {
      run.deleteRecursively()
    }
  }

  private suspend fun <T> onStream(body: () -> T): T = suspendCancellableCoroutine { continuation ->
    streamThread.execute {
      runCatching(body)
        .onSuccess { continuation.resume(it) }
        .onFailure { continuation.resumeWithException(it) }
    }
  }

  /** The CRS folder's files by name, with their sizes. */
  private fun files(folder: File): Map<String, Long> =
    folder.listFiles().orEmpty().filter { it.isFile }.associate { it.name to it.length() }
}
