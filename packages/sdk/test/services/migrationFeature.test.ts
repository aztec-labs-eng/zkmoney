import { describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideFeature } from "@obsidion/core/types"
import { readMigrationFeature } from "../../src/services/migrationFeature.js"

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address

const SOURCE_PORTAL = addr(0xa1)
const DESTINATION_PORTAL = addr(0xa2)
const EXECUTOR = addr(0xe1)
const SUBSIDY = addr(0xe2)
const PAYOUT_TOKEN = addr(0xd1)

const feature = (sourcePortal: Address, id = "fea-migration-v6"): OxideFeature => ({
  id,
  project: "migration",
  bridges: { destination: "brg-dai-v6" },
  contracts: { migrationExecutor: EXECUTOR, migrationExecutorSubsidy: SUBSIDY },
  variables: { sourcePortal, payoutToken: PAYOUT_TOKEN },
})

const destination = (features?: OxideFeature[]) => ({ portal: DESTINATION_PORTAL, features })

/** A client whose executor reports `onChain`. */
function client(onChain: Partial<Record<string, Address>> = {}) {
  const values: Record<string, Address> = {
    SOURCE_PORTAL,
    DESTINATION_PORTAL,
    SUBSIDY,
    PAYOUT_TOKEN,
    ...onChain,
  }
  return {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => values[functionName]),
  }
}

describe("readMigrationFeature", () => {
  it("finds the feature that serves the source portal, checked against its executor", async () => {
    const c = client()
    const other = { ...feature(addr(0xa3), "fea-other"), contracts: {} }

    const found = await readMigrationFeature(
      c as never,
      destination([other, feature(SOURCE_PORTAL)]),
      SOURCE_PORTAL.replace("a1", "A1") as Address,
    )

    expect(found).toEqual({
      id: "fea-migration-v6",
      executor: EXECUTOR,
      subsidy: SUBSIDY,
      payoutToken: PAYOUT_TOKEN,
      destinationBridge: "brg-dai-v6",
    })
    expect(c.readContract.mock.calls.map(([r]) => r)).toEqual(
      ["SOURCE_PORTAL", "DESTINATION_PORTAL", "SUBSIDY", "PAYOUT_TOKEN"].map((functionName) =>
        expect.objectContaining({ address: EXECUTOR, functionName }),
      ),
    )
  })

  it("is undefined when the deployment lists no feature for the source portal", async () => {
    const c = client()
    expect(await readMigrationFeature(c as never, destination(), SOURCE_PORTAL)).toBeUndefined()
    expect(
      await readMigrationFeature(c as never, destination([feature(addr(0xa3))]), SOURCE_PORTAL),
    ).toBeUndefined()
    expect(c.readContract).not.toHaveBeenCalled()
  })

  it.each([
    ["source portal", { SOURCE_PORTAL: addr(0xa3) }, "serves another pair of portals"],
    ["destination portal", { DESTINATION_PORTAL: addr(0xa3) }, "serves another pair of portals"],
    ["subsidy", { SUBSIDY: addr(0xe3) }, "pays through another subsidy"],
    ["payout token", { PAYOUT_TOKEN: addr(0xd2) }, "pays through another subsidy"],
  ])("refuses an executor that names another %s", async (_, onChain, message) => {
    await expect(
      readMigrationFeature(
        client(onChain) as never,
        destination([feature(SOURCE_PORTAL)]),
        SOURCE_PORTAL,
      ),
    ).rejects.toThrow(message)
  })
})
