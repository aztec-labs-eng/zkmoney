// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { describe, expect, it } from "vitest"
import { fixed, memoryStore, queries } from "@obsidion/front-core"
import type { ContractService, ObsidionWallet } from "@obsidion/sdk"
import { contractAddresses } from "../../src/session/contractAddresses"

const ADDRESS = "0x2a"

function world(failing: "l2" | "node") {
  let fail = true
  const answer = async () => {
    if (!fail) return { toString: () => ADDRESS }
    fail = false
    throw new Error("down")
  }
  const contractService = {
    oxideTuple: async () => null,
    getContractAddress: failing === "l2" ? answer : async () => ({ toString: () => ADDRESS }),
  } as unknown as ContractService
  const nodeInfo = async () => ({
    l1ContractAddresses: { rollupAddress: await (failing === "node" ? answer() : ADDRESS) },
    protocolContractAddresses: {},
  })
  const node = { getNodeInfo: nodeInfo } as unknown as ObsidionWallet["node"]
  const query = queries({
    pace: createPace({ signalled: false }),
    visible: memoryStore(true).readonly,
    now: () => Date.now(),
  })
  return contractAddresses(query, {
    contractService: fixed("contractService", contractService),
    wallet: fixed("wallet", { node }),
  })()
}

describe("contract addresses", () => {
  it.each(["l2", "node"] as const)("reads again after a failed %s read", async (failing) => {
    const entry = world(failing)
    await expect(entry.read()).rejects.toThrow()
    const groups = await entry.read()
    const group = failing === "l2" ? groups[0] : groups[2]
    expect(group.rows[0].value).toBe(ADDRESS)
  })
})
