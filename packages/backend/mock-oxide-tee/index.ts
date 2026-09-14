import { BackendType, Barretenberg } from "@aztec/bb.js"
import { startEnclave } from "@oxide/tee-enclave/start.js"
import { execSync } from "node:child_process"
import { createHash } from "node:crypto"
import { closeSync, openSync, readSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing required env var ${name}`)
  return value
}

// MockNitroValidator (see deploySandboxOxide.ts) ignores attestation content entirely and returns
// pointers pre-configured at registration time — so this provider needs no signing key, cert
// chain, or CBOR/COSE structure, just the flat PCR0(48) || userData(32) byte layout.
const pcr0Hex = requireEnv("OXIDE_LOCAL_DEV_PCR0_HEX").replace(/^0x/, "")
const localDevPcr0 = Buffer.from(pcr0Hex, "hex")
if (localDevPcr0.length !== 48) {
  throw new Error(`OXIDE_LOCAL_DEV_PCR0_HEX must decode to 48 bytes, got ${localDevPcr0.length}`)
}

const crsDir = process.env.CRS_PATH ?? join(homedir(), ".bb-crs")
const log = (msg: string) => console.log(`[mock-tee crs] ${msg}`)

function sh(cmd: string): string {
  try {
    return execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  } catch (err) {
    const { stdout, message } = err as { stdout?: string; message: string }
    return stdout || `(${cmd}: ${message.split("\n")[0]})`
  }
}

function headOf(path: string, length: number): Buffer {
  const fd = openSync(path, "r")
  const buf = Buffer.alloc(length)
  const n = readSync(fd, buf, 0, length, 0)
  closeSync(fd)
  return buf.subarray(0, n)
}

function dumpCrsDir(): void {
  log(`dir ${crsDir}`)
  log(sh(`ls -la --time-style=full-iso ${crsDir}`))
  log(sh(`sha256sum ${crsDir}/*`))
  log(sh(`lsof +D ${crsDir}`))
  try {
    const head = headOf(join(crsDir, "bn254_g1_compressed.dat"), 4 * 1024 * 1024)
    log(`compressed first 4MB: read=${head.length} sha256=${createHash("sha256").update(head).digest("hex")}`)
    log(`compressed first 64 bytes: ${head.subarray(0, 64).toString("hex")}`)
  } catch (err) {
    log(`compressed head unreadable: ${(err as Error).message}`)
  }
}

// Each enclave worker inits a 1-point CRS, which bb only accepts from the uncompressed on-disk
// cache: a cold cache makes every worker download a 32-byte compressed file bb rejects, and the
// workers' concurrent writes tear the cache for anyone else reading it. Fill it once, up front.
dumpCrsDir()
try {
  const bb = await Barretenberg.new({ backend: BackendType.Wasm, threads: 1, srsSize: 2 ** 19, logger: log })
  await bb.destroy()
} catch (err) {
  log(`pre-warm failed: ${(err as Error).message}`)
  dumpCrsDir()
  throw err
}
dumpCrsDir()

await startEnclave({
  async attest(userData: Buffer): Promise<Buffer> {
    return Buffer.concat([localDevPcr0, userData])
  },
})
