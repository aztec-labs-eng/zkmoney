import { BackendType, Barretenberg } from "@aztec-foundation/bb.js"
import { startEnclave } from "@oxide/tee-enclave/start.js"

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing required env var ${name}`)
  return value
}

const pcr0Hex = requireEnv("OXIDE_LOCAL_DEV_PCR0_HEX").replace(/^0x/, "")
const localDevPcr0 = Buffer.from(pcr0Hex, "hex")
if (localDevPcr0.length !== 48) {
  throw new Error(`OXIDE_LOCAL_DEV_PCR0_HEX must decode to 48 bytes, got ${localDevPcr0.length}`)
}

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
