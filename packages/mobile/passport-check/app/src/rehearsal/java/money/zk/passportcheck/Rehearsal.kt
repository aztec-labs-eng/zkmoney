package money.zk.passportcheck

import android.app.Activity
import android.system.Os
import android.system.OsConstants
import android.util.Log
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.noirandroid.lib.Noir
import id.zkpassport.sdk.core.FaceScan
import id.zkpassport.sdk.core.ProgressListener
import id.zkpassport.sdk.core.ProofMode
import id.zkpassport.sdk.core.ProofProgress
import id.zkpassport.sdk.core.ProofResult
import id.zkpassport.sdk.core.Request
import java.util.logging.Logger
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

private const val CANARY = "CANARY"
private var note by mutableStateOf("")
private var cameraIsOpen by mutableStateOf(false)

/** What the emulator can stand in for: the chip, by ZKPassport's made-up passport, and everything that could leak. */
@Composable
fun Rehearsal(activity: Activity) {
    Action("Made-up passport") { Check.run(activity, devMode = true) { proveTestPassport(it) } }
    Action("Made-up passport, cloud mode") {
        Check.run(activity, devMode = true, mode = ProofMode.COMPRESSED) { proveTestPassport(it) }
    }
    Action("Refused chip") { Check.run(activity) { refuseChip() } }
    Action("Noise") { makeNoise() }
    Action("Camera") { cameraIsOpen = !cameraIsOpen }
    Action("Java crash") { error("$CANARY in a Java crash") }
    Action("Native crash") { Os.kill(Os.getpid(), OsConstants.SIGSEGV) }
    if (note.isNotEmpty()) Words(note)
    if (cameraIsOpen) Box(Modifier.fillMaxWidth().height(420.dp)) { Camera() }
}

@Composable
private fun Action(name: String, onClick: () -> Unit) =
    OutlinedButton(onClick, Modifier.fillMaxWidth()) { Text(name) }

@Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")
@Composable
private fun Camera() = id.zkpassport.sdk.MrzScanScreen(
    onScan = {
        note = "The camera read a document number of ${it.documentNumber.length} characters."
        cameraIsOpen = false
    },
    onTypeDetails = { cameraIsOpen = false },
)

/** The log lines of the SDK's chip read, then the proofs of the made-up passport. */
private suspend fun proveTestPassport(request: Request): ProofResult {
    Log.i("ZKPassport", "Chip found")
    delay(1_200)
    Log.i("ZKPassport", "Chip read done")
    val noScan: FaceScan? = null
    return withContext(Dispatchers.Default) {
        request.prove(testPassport, noScan, object : ProgressListener {
            override fun onProgress(progress: ProofProgress) = Unit
        })
    }
}

private fun refuseChip(): Nothing {
    Log.i("ZKPassport", "Chip found")
    Log.w("ZKPassport", "Chip read failed", IllegalStateException("$CANARY KeyRefusedException (SW = 0x6300: $CANARY)"))
    throw CancellationException()
}

/** One line through each way a library can log, the prover's own included. */
private fun makeNoise() {
    Log.e(CANARY, "$CANARY from Android's Log", IllegalStateException("$CANARY in a stack trace"))
    println("$CANARY from println")
    System.err.println("$CANARY from System.err")
    IllegalStateException("$CANARY from printStackTrace").printStackTrace()
    Logger.getLogger("org.jmrtd").severe("$CANARY from java.util.logging")
    runCatching { Noir.execute("AA==", mapOf("0" to "$CANARY-witness")) }
    note = if (BuildConfig.LOUD) "Made noise." else "Made noise. ${Quiet.droppedLines()} lines dropped so far."
}
