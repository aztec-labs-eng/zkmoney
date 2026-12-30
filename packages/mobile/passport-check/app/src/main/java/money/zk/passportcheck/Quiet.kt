package money.zk.passportcheck

import java.util.logging.Level
import java.util.logging.LogManager
import java.util.logging.Logger

/** Keeps the process silent: no log line and no crash report, whose texts can quote the passport. See quiet.cpp. */
object Quiet {
    /** What the SDK's dropped log lines said about the last chip read. */
    class ChipRead(val milliseconds: Long?, val stopped: Long, val reason: String?)

    // In the order of kReasonWords in quiet.cpp, the most telling first
    private val reasons = listOf(
        "the chip refused the details", "the chip was lost", "the chip broke the protocol", "the chip answered with an error",
        "the connection failed",
    )

    init {
        System.loadLibrary("quiet")
    }

    fun start() {
        install()
        // jmrtd, which reads the chip, logs through java.util.logging
        LogManager.getLogManager().reset()
        Logger.getLogger("").level = Level.OFF
        Thread.setDefaultUncaughtExceptionHandler { _, _ -> Runtime.getRuntime().halt(JAVA_CRASH) }
    }

    fun chipRead(): ChipRead {
        val (foundAt, doneAt, stopped, reasonBits, statusWord) = facts().toList()
        val reason = reasons.indices.firstOrNull { reasonBits shr it and 1L == 1L }?.let(reasons::get)
        val code = if (statusWord == 0L) "" else " (%04X)".format(statusWord)
        return ChipRead(
            milliseconds = if (doneAt > 0) doneAt - foundAt else null,
            stopped = stopped,
            reason = if (doneAt > 0) null else reason?.plus(code),
        )
    }

    fun droppedLines(): Long = facts().last()

    private external fun install()
    private external fun facts(): LongArray
    external fun forget()

    const val JAVA_CRASH = 99
}
