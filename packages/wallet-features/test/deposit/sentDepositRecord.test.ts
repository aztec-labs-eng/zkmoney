// @vitest-environment node
/**
 * The deposit sheet's own view of a transfer it just broadcast: the figures the wallet charged, kept
 * until the store has something better.
 */
import { describe, expect, it } from "vitest"
import type { Address, Hash, Hex } from "viem"
import type { SipaDeposit } from "@obsidion/front-core/headless"
import { pendingDepositRecord, sentDepositRecord } from "../../src/deposit/sentDepositRecord"
import { NETWORK_MAX } from "../fixtures/limits"

const L1_CHAIN_ID = 11155111
const NOW = 1_700_000_100_000
const ROW_DAI = "0x00000000000000000000000000000000000000da" as Address
const ROW_USDC = "0x00000000000000000000000000000000000000c6" as Address
const SIPA = `0x${"11".repeat(20)}` as Address
const FUNDING_TX = `0x${"e6".repeat(32)}` as Hash
const SWEEP_TX = `0x${"5e".repeat(32)}` as Hash
const WALLET = `0x${"a1".repeat(20)}` as Hex

/** The 0.25 relayer sweep fee. */
const FACTS = {
  fee: "0.25",
  token: `0x${"bb".repeat(20)}` as Address,
  sweepFeeAtomic: 250_000_000_000_000_000n,
  txAmountCap: NETWORK_MAX,
}

const SENT = {
  address: SIPA,
  txHash: FUNDING_TX,
  amountAtomic: 100_250_000_000_000_000_000n,
  tokenSymbol: "DAI",
  tokenAddress: ROW_DAI,
  tokenDecimals: 18,
  walletName: "Rainbow",
  walletAddress: WALLET,
}

/** What discovery writes for a pooled address before anything is sent to it. */
const placeholder = (patch: Partial<SipaDeposit> = {}): SipaDeposit =>
  ({
    sipaAddress: SIPA,
    phase: "broadcast",
    amountAtomic: "0",
    tokenSymbol: "DAI",
    l1ChainId: L1_CHAIN_ID,
    startTime: 1_700_000_000_000,
    recipientL2Address: `0x${"0a".repeat(32)}`,
    messageSecret: "0x01",
    recipientHash: "0x02",
    recoveryAddress: `0x${"bb".repeat(20)}`,
    ...patch,
  } as SipaDeposit)

describe("pendingDepositRecord", () => {
  it("stands in with the sent figures, the quoted fee in base units and blank note fields", () => {
    const pending = pendingDepositRecord(SENT, L1_CHAIN_ID, FACTS, NOW)

    expect(pending).toMatchObject({
      sipaAddress: SIPA,
      phase: "funding",
      amountAtomic: SENT.amountAtomic.toString(),
      fee: FACTS.sweepFeeAtomic.toString(),
      tokenSymbol: "DAI",
      tokenAddress: ROW_DAI,
      tokenDecimals: 18,
      l1ChainId: L1_CHAIN_ID,
      fundingTxHash: FUNDING_TX,
      walletName: "Rainbow",
      walletAddress: WALLET,
      recipientL2Address: "",
      messageSecret: "",
      recipientHash: "",
      recoveryAddress: "",
    })
    expect(pending.startTime).toBe(NOW)
  })
})

describe("sentDepositRecord", () => {
  it("keeps the charged figures over a freshly resolved address", () => {
    // Resolution seeds the record before any transfer exists: a zero amount there is "nothing sent
    // yet", never "this deposit was for nothing".
    const merged = sentDepositRecord(
      SENT,
      placeholder({ phase: "resolved" }),
      L1_CHAIN_ID,
      FACTS,
      NOW,
    )!

    expect(merged.amountAtomic).toBe(SENT.amountAtomic.toString())
    expect(merged.phase).toBe("funding")
    expect(merged.fundingTxHash).toBe(FUNDING_TX)
  })

  it("keeps the sent token over a pooled placeholder's manifest token", () => {
    const pooled = placeholder({
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      tokenAddress: `0x${"da".repeat(20)}` as Address,
    })

    const usdc = { ...SENT, tokenSymbol: "USDC", tokenAddress: ROW_USDC, tokenDecimals: 6 }
    const merged = sentDepositRecord(usdc, pooled, L1_CHAIN_ID, FACTS, NOW)!

    expect(merged.tokenSymbol).toBe("USDC")
    expect(merged.tokenDecimals).toBe(6)
    expect(merged.tokenAddress).toBe(ROW_USDC)
    expect(merged.fee).toBe(FACTS.sweepFeeAtomic.toString())
    expect(merged.phase).toBe("funding")
    // The placeholder's note fields are known; the stand-in's blanks do not win over them.
    expect(merged.messageSecret).toBe("0x01")
  })

  it("upgrades to the store's own amount, fee and hashes once the sweep lands", () => {
    const swept = placeholder({
      phase: "sweeping",
      amountAtomic: "100000000000000000000",
      fee: "400000000000000000",
      netAmount: "100000000000000000000",
      sweepTxHash: SWEEP_TX,
    })

    const merged = sentDepositRecord(SENT, swept, L1_CHAIN_ID, FACTS, NOW)!

    expect(merged).toMatchObject({
      phase: "sweeping",
      amountAtomic: "100000000000000000000",
      fee: "400000000000000000",
      sweepTxHash: SWEEP_TX,
    })
    // The charged view still owns what only it knows.
    expect(merged.fundingTxHash).toBe(FUNDING_TX)
  })

  it("keeps a recovered record's own phase and token, zero amount and all", () => {
    // A recovery empties the address, so the record reads zero: a settled fact, not a placeholder.
    const recovered = placeholder({
      phase: "recovered",
      amountAtomic: "0",
      tokenSymbol: "USDT",
      tokenDecimals: 6,
      recoveryTxHash: SWEEP_TX,
    })

    const merged = sentDepositRecord(SENT, recovered, L1_CHAIN_ID, FACTS, NOW)!

    expect(merged).toMatchObject({ phase: "recovered", amountAtomic: "0", tokenSymbol: "USDT" })
    expect(merged.fundingTxHash).toBe(FUNDING_TX)
  })

  it("is the stand-in alone while the store holds nothing for the address", () => {
    expect(sentDepositRecord(SENT, undefined, L1_CHAIN_ID, FACTS, NOW)).toMatchObject({
      phase: "funding",
      amountAtomic: SENT.amountAtomic.toString(),
    })
  })

  it("falls back to the store while the quote is unknown", () => {
    const stored = placeholder()
    expect(sentDepositRecord(SENT, stored, L1_CHAIN_ID, undefined, NOW)).toBe(stored)
  })
})
