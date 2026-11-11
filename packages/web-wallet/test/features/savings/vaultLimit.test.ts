// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { HoldingPrice, MoveLimits, MoveQuote } from "@obsidion/front-core"
import { selectVaultLimit } from "../../../src/features/savings/vaultLimit"

const ONE = 10n ** 18n
const USDC = 10n ** 6n
const OPEN: MoveLimits = { maxDeposit: 2n ** 255n, maxRedeem: 2n ** 255n }
/** A vault of a 6-decimal asset whose share redeems for 1.05. */
const PRICE: HoldingPrice = {
  sharePrice: 1_050_000n,
  shareDecimals: 18,
  shareSymbol: "vUSDC",
  assetDecimals: 6,
  assetSymbol: "USDC",
  readAt: 1,
}
/** A move whose conversion delivers `deposited` of the asset, or that redeems `redeemed` shares. */
const move = (deposited: bigint, redeemed = 0n) => ({
  amount: redeemed,
  quote: { conversionOut: deposited, routed: redeemed } as MoveQuote,
})

describe("selectVaultLimit", () => {
  it("refuses nothing the route was priced for, though the vault reports no room and nothing free", () => {
    // A Morpho Vault V2 answers 0 to maxDeposit and maxRedeem by design while it takes deposits.
    const shut = { maxDeposit: 0n, maxRedeem: 0n }
    expect(selectVaultLimit("in", move(50n * USDC), shut, PRICE)).toBeUndefined()
    expect(selectVaultLimit("out", move(0n, 40n * ONE), shut, PRICE)).toBeUndefined()
  })

  it("refuses a move in over the vault's room, with the room in dollars", () => {
    const limits = { ...OPEN, maxDeposit: 50n * USDC }
    expect(selectVaultLimit("in", move(50n * USDC + 1n), limits, PRICE)).toEqual({
      reason: "vaultFull",
      room: 50n * ONE,
    })
    expect(selectVaultLimit("in", move(50n * USDC), limits, PRICE)).toBeUndefined()
  })

  it("refuses a move out over what the vault can redeem, with those shares' worth in dollars", () => {
    const limits = { ...OPEN, maxRedeem: 40n * ONE }
    expect(selectVaultLimit("out", move(0n, 40n * ONE + 1n), limits, PRICE)).toEqual({
      reason: "illiquidVault",
      room: 42n * ONE,
    })
    expect(selectVaultLimit("out", move(0n, 40n * ONE), limits, PRICE)).toBeUndefined()
  })

  it("names no room under a cent, or while the vault's price is unread", () => {
    const full = { ...OPEN, maxDeposit: 9_999n }
    expect(selectVaultLimit("in", move(USDC), full, PRICE)).toEqual({ reason: "vaultFull" })
    expect(selectVaultLimit("in", move(USDC), { ...OPEN, maxDeposit: 10_000n }, PRICE)).toEqual({
      reason: "vaultFull",
      room: ONE / 100n,
    })
    expect(selectVaultLimit("in", move(USDC), { ...OPEN, maxDeposit: 0n }, undefined)).toEqual({
      reason: "vaultFull",
    })
  })

  it("refuses a move its vault's route could not price for being over the limit", () => {
    const limits = { maxDeposit: 50n * USDC, maxRedeem: 40n * ONE }
    expect(selectVaultLimit("in", { amount: 50n * ONE + 1n }, limits, PRICE)).toEqual({
      reason: "vaultFull",
      room: 50n * ONE,
    })
    expect(selectVaultLimit("in", { amount: 50n * ONE }, limits, PRICE)).toBeUndefined()
    expect(selectVaultLimit("out", { amount: 40n * ONE + 1n }, limits, PRICE)).toEqual({
      reason: "illiquidVault",
      room: 42n * ONE,
    })
    expect(selectVaultLimit("out", { amount: 40n * ONE }, limits, PRICE)).toBeUndefined()
    // Unpriced, a move in has no figure in the asset to hold against the limit.
    expect(selectVaultLimit("in", { amount: 50n * ONE + 1n }, limits, undefined)).toBeUndefined()
  })

  it("refuses nothing before the move is priced or the limits are read", () => {
    const shut = { maxDeposit: 0n, maxRedeem: 0n }
    expect(selectVaultLimit("in", undefined, shut, PRICE)).toBeUndefined()
    expect(selectVaultLimit("in", move(USDC), undefined, PRICE)).toBeUndefined()
    expect(selectVaultLimit("out", move(0n, ONE), undefined, PRICE)).toBeUndefined()
  })
})
