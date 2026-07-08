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

await startEnclave({
  async attest(userData: Buffer): Promise<Buffer> {
    return Buffer.concat([localDevPcr0, userData])
  },
})
