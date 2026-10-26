import { BackendType, Barretenberg } from "@aztec-foundation/bb.js"
import { startEnclave } from "@oxide/tee-enclave/start.js"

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

// Each enclave worker inits a 1-point CRS, which bb only accepts from the uncompressed on-disk
// cache: a cold cache makes every worker download a 32-byte compressed file bb rejects, and the
// workers' concurrent writes tear the cache for anyone else reading it. Fill it once, up front.
// The logger shows in servers.log whether this read the seeded cache or downloaded.
const bb = await Barretenberg.new({
  backend: BackendType.Wasm,
  threads: 1,
  srsSize: 2 ** 19,
  logger: (msg: string) => console.log(`[mock-tee crs] ${msg}`),
})
await bb.destroy()

await startEnclave({
  async attest(userData: Buffer): Promise<Buffer> {
    return Buffer.concat([localDevPcr0, userData])
  },
})
