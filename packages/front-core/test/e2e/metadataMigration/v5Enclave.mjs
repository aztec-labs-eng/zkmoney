// A mock enclave of the v5 source, run with the runner artifact's own Node and enclave code, so a v5
// wallet signs refunds as it does in production. Its keys exist before the source portal does: it
// prints them, and the runner registers them on the portal at `start`. It then reads the portal
// context from stdin, starts the enclave workers, and serves the fleet's HTTP RPC.
//
// Usage: <artifact>/bin/node v5Enclave.mjs <artifact root> <http port>
import { createServer } from "node:http"
import net from "node:net"
import { availableParallelism } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { pathToFileURL } from "node:url"

const [root, httpPort] = process.argv.slice(2)
const load = (path) => import(pathToFileURL(join(root, "yarn-project", path)).href)
const { createEnclaveKeyMaterial, toWorkerData } = await load("tee-enclave/dest/worker_data.js")
const { WorkerPool } = await load("tee-enclave/dest/worker_pool.js")
const { SignatureBudget } = await load("tee-enclave/dest/signature_budget.js")
const { startRpcServer } = await load("tee-enclave/dest/rpc.js")
const { FrameReader } = await load("tee-proxy/dest/framing.js")
const { AztecAddress } = await load("node_modules/@aztec/stdlib/dest/aztec-address/index.js")
const { EthAddress } = await load("node_modules/@aztec/foundation/dest/eth-address/index.js")
const { BackendType, Barretenberg } = await load("node_modules/@aztec/bb.js/dest/node/index.js")

// Each worker inits a one-point CRS, which bb reads only from an uncompressed cache at CRS_PATH.
// Decompress the artifact's points into it once, as the sandbox's mock enclave does.
await (
  await Barretenberg.new({ backend: BackendType.Wasm, threads: 1, srsSize: 2 ** 19 })
).destroy()

// The source portal admits these keys by registration alone; nothing reads the PCR0 here.
const material = await createEnclaveKeyMaterial({
  attest: async (userData) => Buffer.concat([Buffer.alloc(48), userData]),
})
const { userData } = material.attestation
const hex = (b) => b.toString()
console.log(
  JSON.stringify({
    publicKey: { x: hex(userData.publicKeyX), y: hex(userData.publicKeyY) },
    encryptionPublicKey: { x: hex(userData.encPubKeyX), y: hex(userData.encPubKeyY) },
  }),
)

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
const portal = JSON.parse((await lines.next()).value)
const pool = new WorkerPool(
  Math.min(availableParallelism(), 4),
  toWorkerData(
    material,
    {
      l1Portal: EthAddress.fromString(portal.l1Portal),
      l1ChainId: BigInt(portal.l1ChainId),
      l2Portal: AztecAddress.fromStringUnsafe(portal.l2Portal),
      rollupVersion: BigInt(portal.rollupVersion),
    },
    SignatureBudget.create(),
  ),
)
await pool.start()
const rpc = startRpcServer(
  (payload) => pool.dispatch(payload),
  { host: "127.0.0.1", port: 0 },
  (err) => console.error("[v5 enclave]", err),
)
await new Promise((resolve) => rpc.once("listening", resolve))

// The fleet's HTTP front, as tee-proxy serves it: one framed request per POST /rpc.
const http = createServer(async (req, res) => {
  res.setHeader("access-control-allow-origin", "*")
  if (req.method === "OPTIONS") {
    res.setHeader("access-control-allow-headers", "content-type, x-oxide-tee")
    return res.writeHead(204).end()
  }
  if (req.method !== "POST" || req.url !== "/rpc") return res.writeHead(404).end()
  const body = Buffer.concat(await Array.fromAsync(req))
  const socket = net.createConnection({ host: "127.0.0.1", port: rpc.address().port })
  // The enclave answers on this socket, so its write side stays open.
  socket.write(body)
  const reader = new FrameReader()
  for await (const chunk of socket) {
    const [payload] = reader.push(chunk)
    if (!payload) continue
    const length = Buffer.alloc(4)
    length.writeUInt32BE(payload.length)
    socket.destroy()
    res.setHeader("content-type", "application/octet-stream")
    return res.end(Buffer.concat([length, payload]))
  }
  res.writeHead(502).end("enclave closed the connection")
})
http.listen(Number(httpPort), "127.0.0.1", () => console.log("ready"))
