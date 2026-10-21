import { expect, it } from "vitest"
import type { Address, PublicClient } from "@aztec/viem"
import { readOrdinaryDepositFee, StalePlanError } from "../../src/services/metadataMigration.js"

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address

it("refuses a table that routes deposits to another portal", async () => {
  const table = (portal: Address) =>
    ({
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "rowFor" ? [portal, addr(0), 1n, 2n] : 10n ** 24n,
    } as unknown as PublicClient)
  const route = { forwardingTable: addr(20), token: addr(31), portal: addr(30) }
  expect(await readOrdinaryDepositFee(table(addr(30)), route)).toBe(3n)
  await expect(readOrdinaryDepositFee(table(addr(5)), route)).rejects.toBeInstanceOf(
    StalePlanError,
  )
})
