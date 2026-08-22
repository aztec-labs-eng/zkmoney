/**
 * Divergence guard for the pinned counterfactual ClaimFPC addresses (CLAIM_FPC_ADDRESS_PINS):
 * oxide's skim pool deposits to these, so they are the values handed to their team. Each pin is
 * recomputed here from the freshly built claim_fpc artifact + the pinned password hash — a
 * contract, salt, or password change moves the address, fails this test, and is the signal to
 * update the pin and re-share the address with oxide. The deploy path refuses divergence too
 * (FPCDeployer.deployClaimFPC).
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import {
  CLAIM_FPC_ADDRESS_PINS,
  Network,
  SANDBOX_CLAIM_FPC_PASSWORD,
} from "@obsidion/core/constants"
import {
  claimFpcPasswordHash,
  getClaimFpcInstance,
} from "../../src/feePaymentMethod/claimFpcRefuel.js"

async function claimFpcArtifact() {
  const artifactJson = await import(
    "../../../contracts/src/artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}

describe("ClaimFPC pinned counterfactual addresses", () => {
  it("recomputes every pinned address from the artifact and pinned password hash", async () => {
    const artifact = await claimFpcArtifact()
    const pins = Object.entries(CLAIM_FPC_ADDRESS_PINS)
    expect(pins.length).toBeGreaterThan(0)
    for (const [network, pin] of pins) {
      const instance = await getClaimFpcInstance(
        artifact,
        Fr.fromHexString(pin.passwordHash),
        Fr.fromHexString(pin.salt),
      )
      expect(instance.address.toString(), network).toBe(pin.address)
    }
  })

  it("links the fixed sandbox password to its pinned hash", async () => {
    expect((await claimFpcPasswordHash(SANDBOX_CLAIM_FPC_PASSWORD)).toString()).toBe(
      CLAIM_FPC_ADDRESS_PINS[Network.SANDBOX]!.passwordHash,
    )
  })

  it("rejects an empty password instead of hashing the zero packing", async () => {
    await expect(claimFpcPasswordHash("")).rejects.toThrow(/must not be empty/)
  })
})
