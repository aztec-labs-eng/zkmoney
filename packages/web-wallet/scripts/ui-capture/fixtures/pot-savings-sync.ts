import type { SavingsQuote } from "@obsidion/front-core"
import * as actual from "../../../src/features/paylink/potSavingsSync"
import { potFixtureEarned, potsState, SAVINGS_PORTAL, SAVINGS_TOKEN } from "./pots"
export * from "../../../src/features/paylink/potSavingsSync"

/** A pots capture reads no L1: shares redeem one for one at a fixed rate, and fees are fixed. */
const SHARE = 10n ** 18n
const FEE = 2n * 10n ** 17n

export const potSavingsChoice: typeof actual.potSavingsChoice = async () =>
  potsState() ? { token: SAVINGS_TOKEN, arrivalPortal: SAVINGS_PORTAL } : actual.potSavingsChoice()
export const potVersionGate: typeof actual.potVersionGate = async (params) =>
  potsState() ? null : actual.potVersionGate(params)
export const potSharePrice: typeof actual.potSharePrice = async () =>
  potsState() ? { sharePrice: SHARE, apy: 0.045, readAt: Date.now() } : actual.potSharePrice()
export const potAddQuote: typeof actual.potAddQuote = async (amount) =>
  potsState()
    ? ({ fee: FEE, escrowTip: FEE, net: amount - FEE } as SavingsQuote)
    : actual.potAddQuote(amount)
export const potGrossUp: typeof actual.potGrossUp = async (dai) =>
  potsState() ? { shares: dai + FEE, fee: FEE } : actual.potGrossUp(dai)
export const potSkyDepositAddress: typeof actual.potSkyDepositAddress = async (deps, fragment) =>
  potsState()
    ? { address: `0x${"5e".repeat(20)}`, minimum: 2n * SHARE, published: Promise.resolve() }
    : actual.potSkyDepositAddress(deps, fragment)
export const potEarned: typeof actual.potEarned = (pot, held, sharePrice) =>
  potsState() ? potFixtureEarned(pot) : actual.potEarned(pot, held, sharePrice)
