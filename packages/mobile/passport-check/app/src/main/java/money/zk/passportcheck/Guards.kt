package money.zk.passportcheck

import com.noirandroid.lib.Noir
import id.zkpassport.sdk.core.CircuitToProve
import id.zkpassport.sdk.core.HttpClient
import id.zkpassport.sdk.core.HttpException
import id.zkpassport.sdk.core.HttpRequest
import id.zkpassport.sdk.core.HttpResponse
import id.zkpassport.sdk.core.Prover
import id.zkpassport.sdk.core.ProverException
import id.zkpassport.sdk.core.WebSocketConnection
import java.io.File
import java.net.URI
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * The SDK's network, for public files only: a GET to the four hosts that serve them, and the registry's lists on Aztec
 * testnet. Refuses the rest, so no proof input can go to ZKPassport's cloud prover.
 */
class FilesOnlyHttp(private val http: HttpClient) : HttpClient {
    val bytes = AtomicLong()
    val refused = AtomicInteger()

    override suspend fun send(request: HttpRequest): HttpResponse {
        check(request)
        return http.send(request).also { bytes.addAndGet(it.body.size.toLong()) }
    }

    override suspend fun download(request: HttpRequest, path: String): UShort {
        check(request)
        return http.download(request, path).also { bytes.addAndGet(File(path).length()) }
    }

    override fun openWebSocket(url: String): WebSocketConnection {
        refused.incrementAndGet()
        throw UnsupportedOperationException()
    }

    private fun check(request: HttpRequest) {
        val url = URI(request.url)
        val allowed = if (request.body == null) url.scheme == "https" && url.host in fileHosts else request.url == REGISTRY
        if (allowed) return
        refused.incrementAndGet()
        throw HttpException.Failed("not allowed in this app")
    }

    private companion object {
        const val REGISTRY = "https://aztec-testnet.drpc.org"
        val fileHosts = setOf(
            "certificates.zkpassport.id", "circuits2.zkpassport.id", "sanctions.zkpassport.id", "crs.aztec.network",
        )
    }
}

/** The SDK's prover, in memory only. Keeps each proof until [verifyAll], which checks and drops them. */
class KeepingProver(private val prover: Prover) : Prover {
    private val made = mutableListOf<Pair<ByteArray, ByteArray>>()

    override suspend fun setUp(srsPath: String, circuitSize: UInt) = prover.setUp(srsPath, circuitSize)

    override suspend fun prove(circuit: CircuitToProve): ByteArray {
        // From this size the SDK's prover keeps part of its memory in a file
        if (circuit.size >= 1_048_576u) throw ProverException.Failed("the circuit is too large for memory alone")
        return prover.prove(circuit).also { made += it to circuit.vkey }
    }

    fun forget() = made.clear()

    /** How many proofs hold, and how many there were. */
    fun verifyAll(): Pair<Int, Int> {
        val proofs = made.toList()
        forget()
        return proofs.count { (proof, key) -> runCatching { Noir.verify(proof.toHex(), key.toHex(), "ultra_honk") }.getOrDefault(false) } to
            proofs.size
    }

    private fun ByteArray.toHex() = joinToString("") { "%02x".format(it) }
}
