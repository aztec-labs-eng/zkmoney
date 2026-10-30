import { vi } from "vitest"
import type { Address } from "viem"
import type { SipaDepositSyncResult } from "@obsidion/front-core"
import {
  observeDeposits,
  resetDepositPassesForTests,
} from "../../src/features/deposit/depositPasses"
import { getSipaDepositGateway } from "../../src/features/deposit/sipaGateway"
import { patchSipaDeposit, seedSipaDeposit, testSipaDeposits } from "./sipaDeposits"

/**
 * Stands in for the rail's observe-only pass, behind the real scheduler: each pass writes what
 * `held` answers, in fee-token units, onto the record of each address `addresses` names. A pass
 * that sees nothing new writes nothing, as the rail's does.
 */
export function provideFakeDepositRail(opts: {
  addresses: () => readonly (string | undefined)[]
  held: (address: Address) => bigint | Promise<bigint>
  token?: (address: Address) => Address | undefined
}) {
  resetDepositPassesForTests()
  const observe = vi.spyOn(getSipaDepositGateway(), "observe").mockImplementation(async () => {
    for (const address of opts.addresses()) {
      if (!address) continue
      const balance = await opts.held(address as Address)
      const stored = await testSipaDeposits().get(address)
      if (stored?.observedFrom && stored.heldBalance === balance.toString()) continue
      const token = opts.token?.(address as Address)
      const seen = {
        observedFrom: "1",
        heldBalance: balance.toString(),
        ...(balance > 0n && token ? { tokenAddress: token } : {}),
      }
      if (stored) await patchSipaDeposit(address, seen)
      else
        await seedSipaDeposit({
          sipaAddress: address as Address,
          phase: "resolved",
          networkId: "0xnet",
          amount: "0",
          startTime: Date.now(),
          ...seen,
        } as never)
    }
    return {} as SipaDepositSyncResult
  })
  observeDeposits({} as never, `0x${"cd".repeat(32)}`)
  return observe
}
