import { describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec/aztec.js/addresses"

vi.mock("@oxide/refund-proof/frozen_notes_refund/artifact.js", () => ({ RefundCircuit: {} }))

const { FrozenNotesMigrationRuntime } = await import(
  "../../src/services/FrozenNotesMigrationRuntime.js"
)

describe("FrozenNotesMigrationRuntime", () => {
  it("refuses a stub refund circuit before reading the chain", async () => {
    const address = EthAddress.random()
    const node = { getNodeInfo: vi.fn() }
    const runtime = new FrozenNotesMigrationRuntime({
      node,
      token: { address },
      portal: { address },
      rollup: address.toString(),
      rollupVersion: 1n,
      owner: { address },
      executor: address,
      tipRecipient: address,
    } as never)

    await expect(runtime.validate(address.toString())).rejects.toThrow(
      "The frozen-notes refund circuit is a build stub",
    )
    expect(node.getNodeInfo).not.toHaveBeenCalled()
  })
})
