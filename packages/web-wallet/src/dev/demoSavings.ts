/**
 * Demo-mode Savings: a fixed position and quote over the real move store, so the Savings surfaces
 * render offline for captures. Moves are refused; nothing here reaches a chain.
 */
import { SHARE, savingsValue, type SavingsSource } from "@obsidion/front-core"
import { getSavingsMoveStore } from "../features/savings/savingsMoveStore"

const ONE = 10n ** 18n
/** 1.07 DAI a share: a price other than one, so every figure shows the conversion. */
const SHARE_PRICE = (107n * SHARE) / 100n
const SHARES = (93469n * SHARE) / 100n

export function demoSavingsSource(): SavingsSource {
  return {
    moves: getSavingsMoveStore(),
    read: async () => ({
      shares: SHARES,
      value: savingsValue(SHARES, SHARE_PRICE),
      sharePrice: SHARE_PRICE,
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
