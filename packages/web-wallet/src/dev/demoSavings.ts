/**
 * Demo-mode Savings: a fixed position and quote over the real move store, so the Savings surfaces
 * render offline for captures. Moves are refused; nothing here reaches a chain.
 */
import {
  SHARE,
  savingsValue,
  type SavingsMoveTiming,
  type SavingsSource,
} from "@obsidion/front-core"
import { getSavingsMoveStore } from "../features/savings/savingsMoveStore"

const ONE = 10n ** 18n
/** 1.07 DAI a share: a price other than one, so every figure shows the conversion. */
const SHARE_PRICE = (107n * SHARE) / 100n
const SHARES = (4949034n * SHARE) / 10000n

/** A 36 s slot grid with a two-checkpoint Inbox lag, and a release ten minutes after the landing. */
export function demoSavingsTiming(): SavingsMoveTiming {
  return { grid: { l1GenesisTime: 0, slotDuration: 36, inboxLag: 2 }, releaseSeconds: () => 600 }
}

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
