/** The deployment's L2 token is registered in the wallet's PXE once, and handed back at its address. */
// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DEFAULT_CONTRACTS, getHardcodedArtifact, type ObsidionWallet } from "@obsidion/sdk"
import { registeredOxideToken } from "../../src/oxide/oxideTokenContract"

const L2_TOKEN = `0x${"0a".repeat(32)}`
const TOKEN = AztecAddress.fromStringUnsafe(L2_TOKEN)
const CLASS_ID = "0x01"

/** A PXE that remembers what it was given, over a node that holds the token's instance. */
function wallet() {
  const instance = { address: TOKEN, currentContractClassId: CLASS_ID }
  const instances = new Map<string, unknown>()
  const classes = new Set<string>()
  const pxe = {
    registerContractClass: vi.fn(async () => void classes.add(CLASS_ID)),
    registerContract: vi.fn(async (registered: typeof instance) => {
      instances.set(registered.address.toString(), { originalContractClassId: CLASS_ID })
    }),
    getContractInstance: async (address: AztecAddress) => instances.get(address.toString()),
    getContractArtifact: async (classId: unknown) =>
      classes.has(String(classId)) ? {} : undefined,
  }
  const node = { getContract: vi.fn(async () => instance) }
  return { wallet: { pxe, node } as never as ObsidionWallet, pxe, node }
}

describe("registeredOxideToken", () => {
  it("registers the token once and returns it at its address", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)
    const contracts = { getArtifactForContract: vi.fn(async () => artifact) }
    const w = wallet()
    const tokens = [
      await registeredOxideToken(w.wallet, contracts, L2_TOKEN),
      await registeredOxideToken(w.wallet, contracts, L2_TOKEN),
    ]
    for (const token of tokens) expect(token.address.equals(TOKEN)).toBe(true)
    expect(contracts.getArtifactForContract).toHaveBeenCalledWith(
      DEFAULT_CONTRACTS.oxideToken,
      TOKEN,
    )
    expect(w.node.getContract).toHaveBeenCalledOnce()
    expect(w.pxe.registerContractClass).toHaveBeenCalledOnce()
    expect(w.pxe.registerContract).toHaveBeenCalledOnce()
  })
})
