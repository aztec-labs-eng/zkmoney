import { describe, expect, it } from "vitest"
import { assembleExitRequestInputs, makeDeviceV4Prover } from "@/migration/mobileV4Prover"
import type { GenerationManifestEntry } from "@obsidion/core/types"

const FROZEN: GenerationManifestEntry = {
  version: 3702081260,
  status: "frozen",
  portalAddress: "0x" + "aa".repeat(20),
  bundleAsset: "exit-v4",
}

const CONFIG = { nodeUrl: "http://localhost:8080", l1RpcUrl: "http://localhost:8545", l1ChainId: 31337 }

// The device runtime (v4 PXE boot, passkey/ECDSA account signer, RemoteTeeSigner,
// native v4 bb) is the U6-gated seam. These tests pin the fail-LOUD contract (R5)
// and the trust-model shape (teeSecretKey is NOT a device secret).
describe("mobileV4Prover (device-gated seam)", () => {
  it("prover reports native proving unavailable and fails loud on every runtime call", async () => {
    const p = makeDeviceV4Prover()
    expect(p.isProvingAvailable()).toBe(false)
    await expect(p.getBlockNumber()).rejects.toThrow(/v4 migration runtime not wired/)
    await expect(p.enumerateFrozenNotes()).rejects.toThrow(/v4 migration runtime not wired/)
    await expect(p.buildProof({} as never)).rejects.toThrow(/v4 migration runtime not wired/)
  })

  it("assembles the non-secret routing from the manifest + config", () => {
    const inputs = assembleExitRequestInputs({ frozen: FROZEN, config: CONFIG })
    expect(inputs.nodeUrl).toBe(CONFIG.nodeUrl)
    expect(inputs.l1RpcUrl).toBe(CONFIG.l1RpcUrl)
    expect(inputs.l1ChainId).toBe(31337)
    expect(inputs.frozen).toBe(FROZEN)
  })

  it("the signer fields are prover-held, NOT device raw keys (passkey + remote TEE)", () => {
    const inputs = assembleExitRequestInputs({ frozen: FROZEN, config: CONFIG })
    // Neither throws: the prover holds the account passkey/WebAuthn signer and a
    // RemoteTeeSigner; these DTO fields are non-key placeholders it ignores.
    expect(inputs.teeSecretKey).toBe("0x" + "00".repeat(32))
    expect(inputs.signingKey).toBe("00".repeat(32))
  })

  it("device-sourced fields fail loud until the v4 runtime is wired (R5)", () => {
    const inputs = assembleExitRequestInputs({ frozen: FROZEN, config: CONFIG })
    expect(() => inputs.secretKey).toThrow(/v4 migration runtime not wired/)
    expect(() => inputs.accountAddress).toThrow(/v4 migration runtime not wired/)
    expect(() => inputs.l2TokenAddress).toThrow(/v4 migration runtime not wired/)
    expect(() => inputs.l1Recipient).toThrow(/v4 migration runtime not wired/)
  })
})
