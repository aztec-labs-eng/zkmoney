package money.zk.passportcheck

import android.app.Activity
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import id.zkpassport.sdk.core.AllowedVerificationMethod
import id.zkpassport.sdk.core.Bind
import id.zkpassport.sdk.core.Countries
import id.zkpassport.sdk.core.FaceScan
import id.zkpassport.sdk.core.IdData
import id.zkpassport.sdk.core.NoHandle
import id.zkpassport.sdk.core.ProgressListener
import id.zkpassport.sdk.core.ProofMode
import id.zkpassport.sdk.core.ProofProgress
import id.zkpassport.sdk.core.ProofResult
import id.zkpassport.sdk.core.Query
import id.zkpassport.sdk.core.Request
import id.zkpassport.sdk.core.Service
import id.zkpassport.sdk.core.UniqueIdentifierType
import id.zkpassport.sdk.core.ZkPassport
import id.zkpassport.sdk.core.ZkPassportException
import id.zkpassport.sdk.start
import java.io.File
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class Report(
    val passed: Boolean,
    val headline: String,
    /** A label and its value, as the screen lists them. */
    val lines: List<Pair<String, String>>,
)

/** The one check, kept outside the screen: Android can close the screen while the SDK's own is open. */
object Check {
    private const val DOMAIN = "wallet.zkpass.plyg.zk.money"
    private const val AZTEC_TESTNET = 679261766uL

    /** Nobody's account: the proofs are dropped, and nothing can use them. */
    private const val ACCOUNT = "0x0000000000000000000000000000000000000000000000000000000000000001"

    /** Under this the SDK's prover would keep part of its memory in a file. */
    private const val MEMORY_NEEDED = 6_000_000_000

    var isRunning by mutableStateOf(false)
        private set
    var report by mutableStateOf<Report?>(null)
        private set
    var lastExit by mutableStateOf<String?>(null)
        private set

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    /** Runs the check. [answer] is the SDK's own screens, or the rehearsal's made-up passport. */
    fun run(
        activity: Activity,
        devMode: Boolean = false,
        mode: ProofMode = ProofMode.FAST,
        answer: suspend (Request) -> ProofResult = { it.start(activity) },
    ) {
        if (isRunning) return
        val memory = memoryOf(activity)
        if (memory.totalMem < MEMORY_NEEDED) {
            report = Report(false, "This phone has too little memory for this test.", emptyList())
            return
        }
        isRunning = true
        report = null
        lastExit = null
        Quiet.forget()
        val context = activity.applicationContext
        val http = FilesOnlyHttp(SdkParts.http)
        val prover = KeepingProver(SdkParts.prover(context))
        val steps = Steps(context, prover)
        val peak = PeakMemory()
        scope.launch {
            val sampling = launch(Dispatchers.IO) { peak.sample() }
            val error = runCatching {
                val sdk = ZkPassport(DOMAIN, http, prover, File(context.cacheDir, "zkpassport").path)
                val request = sdk.createRequest(
                    query = Query(nationality = Countries(excluded = listOf("PRK")), sanctions = true),
                    service = Service(
                        scope = "passport-test",
                        devMode = devMode,
                        uniqueIdentifierType = UniqueIdentifierType.NONE,
                        allowedVerificationMethods = listOf(AllowedVerificationMethod.ICAO_CHIP),
                    ),
                    bind = Bind(account = ACCOUNT, chainId = AZTEC_TESTNET),
                    purpose = "Test one passport",
                    mode = mode,
                )
                answer(TimedRequest(request, steps))
                Unit
            }.exceptionOrNull()
            sampling.cancel()
            val memoryLines = peak.lines() + ("Phone memory" to "${memory.totalMem.megabytes()}, ${memory.availMem.megabytes()} free")
            val (valid, made) = withContext(Dispatchers.Default) { if (error == null) prover.verifyAll() else 0 to 0 }
            prover.forget()
            steps.end()
            Leftovers.delete(context)
            val passed = error == null && made > 0 && valid == made
            report = Report(
                passed = passed,
                headline = when {
                    passed -> "Passed. All $made proofs are valid."
                    error == null -> "Not passed. $valid of $made proofs are valid."
                    steps.failure != null -> "Stopped at: ${steps.failure}"
                    error is CancellationException -> "Closed before the proofs started."
                    else -> "Stopped before the proofs started."
                },
                lines = chipLines() + steps.lines() + memoryLines + buildList {
                    add("Downloaded" to http.bytes.get().megabytes())
                    if (http.refused.get() > 0) add("Requests refused" to "${http.refused.get()}")
                },
            )
            isRunning = false
        }
    }

    /** What ended the app during its last check, when something did: Android keeps the step's name, and no more. */
    fun readLastExit(context: Context) {
        val exit = context.getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(null, 0, 1).firstOrNull()
        val step = exit?.processStateSummary?.decodeToString().orEmpty()
        if (exit == null || step.isEmpty()) return
        val reason = when (exit.reason) {
            ApplicationExitInfo.REASON_LOW_MEMORY -> "the phone ran out of memory"
            ApplicationExitInfo.REASON_USER_REQUESTED, ApplicationExitInfo.REASON_USER_STOPPED -> "it was closed"
            ApplicationExitInfo.REASON_EXIT_SELF -> "it crashed (${exit.status})"
            ApplicationExitInfo.REASON_SIGNALED -> "Android ended it, maybe for lack of memory (${exit.status})"
            else -> "Android's reason ${exit.reason}, status ${exit.status}"
        }
        val memory = if (exit.rss > 0) " Memory then: ${(exit.rss * 1024).megabytes()}." else ""
        lastExit = "Last time the app ended at: $step. Why: $reason.$memory"
    }

    private fun chipLines(): List<Pair<String, String>> {
        val read = Quiet.chipRead()
        return buildList {
            read.milliseconds?.let { add("Chip read" to it.seconds()) }
            if (read.stopped > 0) add("Chip reads that stopped" to "${read.stopped}")
            read.reason?.let { add("Last chip problem" to it) }
        }
    }

    private fun memoryOf(context: Context) =
        ActivityManager.MemoryInfo().also { context.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
}

/** The SDK's request, with the time of each step of its proofs. */
private class TimedRequest(private val request: Request, private val steps: Steps) : Request(NoHandle) {
    override fun acceptedIdTypes() = request.acceptedIdTypes()
    override fun cancel() = request.cancel()
    override fun consent() = request.consent()
    override fun facematchMode(id: IdData) = request.facematchMode(id)

    override suspend fun prove(id: IdData, faceScan: FaceScan?, progress: ProgressListener): ProofResult {
        val screen = progress
        steps.start()
        return try {
            request.prove(id, faceScan, object : ProgressListener {
                override fun onProgress(progress: ProofProgress) {
                    steps.next(progress)
                    screen.onProgress(progress)
                }
            }).also { steps.finish() }
        } catch (error: Throwable) {
            steps.fail(error)
            throw error
        }
    }
}

/** The steps of the last try at the proofs. */
private class Steps(private val context: Context, private val prover: KeepingProver) {
    private var began = 0L
    private var ended = 0L
    private var proofs = 0u
    private val started = mutableListOf<Pair<String, Long>>()

    /** The step that failed and the kind of failure. Never the error's text, which can quote the passport. */
    var failure: String? = null
        private set

    @Synchronized
    fun start() {
        prover.forget()
        started.clear()
        failure = null
        ended = 0
        began = SystemClock.elapsedRealtime()
    }

    @Synchronized
    fun next(progress: ProofProgress) {
        val name = when (progress) {
            ProofProgress.GettingReady -> "Get the lists"
            ProofProgress.CheckingId -> "Prepare the passport's data"
            ProofProgress.Downloading -> "Get the circuits"
            // The SDK's total leaves out the sanctions proof, which comes last
            is ProofProgress.Proving -> "Proof ${progress.number} of ${progress.total + 1u}".also { proofs = progress.total + 1u }
            ProofProgress.CheckingSanctions -> "Proof $proofs of $proofs (sanctions)"
            ProofProgress.MatchingFace -> "Face match"
            ProofProgress.FinishingUp -> "Finish"
        }
        started += name to SystemClock.elapsedRealtime()
        context.getSystemService(ActivityManager::class.java).setProcessStateSummary(name.encodeToByteArray())
    }

    @Synchronized
    fun finish() {
        ended = SystemClock.elapsedRealtime()
    }

    @Synchronized
    fun fail(error: Throwable) {
        ended = SystemClock.elapsedRealtime()
        val kind = when (error) {
            is ZkPassportException -> error.code()
            is CancellationException -> "closed"
            else -> "unexpected"
        }
        failure = "${started.lastOrNull()?.first ?: "the start"} ($kind)"
    }

    fun end() = context.getSystemService(ActivityManager::class.java).setProcessStateSummary(null)

    @Synchronized
    fun lines(): List<Pair<String, String>> {
        if (started.isEmpty()) return emptyList()
        val ends = started.drop(1).map { it.second } + ended
        return started.zip(ends) { (name, start), end -> name to (end - start).seconds() } + ("Total after the scan" to (ended - began).seconds())
    }
}

/** The process's highest memory use while a check ran. */
private class PeakMemory {
    private var resident = 0L
    private var proportional = 0L

    suspend fun sample() {
        while (true) {
            resident = maxOf(resident, kilobytes("status", "VmRSS:"))
            proportional = maxOf(proportional, kilobytes("smaps_rollup", "Pss:"))
            delay(200)
        }
    }

    fun lines() = listOf(
        "Peak memory (RSS)" to (maxOf(resident, kilobytes("status", "VmHWM:")) * 1024).megabytes(),
        "Peak memory (PSS)" to (proportional * 1024).megabytes(),
    )

    private fun kilobytes(file: String, field: String): Long =
        File("/proc/self/$file").useLines { lines -> lines.first { it.startsWith(field) } }.filter(Char::isDigit).toLong()
}

private fun Long.seconds() = "%.1f s".format(this / 1000.0)
private fun Long.megabytes() = "%,d MB".format(this / 1_000_000)
