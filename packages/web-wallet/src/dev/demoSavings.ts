/**
 * Demo-mode Savings: a fixed position and quote over the real move store, so the Savings surfaces
 * render offline for captures. Moves are refused; nothing here reaches a chain.
 */
import type { SavingsSource } from "@obsidion/front-core"
import { getSavingsMoveStore } from "../features/savings/savingsMoveStore"

const ONE = 10n ** 18n

export function demoSavingsSource(): SavingsSource {
  return {
    moves: getSavingsMoveStore(),
    read: async () => ({
      shares: 1000n * ONE,
      value: 1000n * ONE + (12n * ONE) / 100n,
      apy: 0.055,
      readAt: Date.now(),
    }),
    quote: async (direction, amount) => {
      const fee = (165n * ONE) / 100n
      return {
        direction,
        amount,
        value: amount,
        releaseTip: (41n * ONE) / 100n,
        sourceCut: ONE / 10n,
        escrowTip: (114n * ONE) / 100n,
        arrivalCut: 0n,
        escrowFunding: amount - fee,
        net: amount - fee,
        fee,
      }
    },
    move: async () => {
      throw new Error("Demo mode moves nothing")
    },
    settle: async () => {},
  }
}
