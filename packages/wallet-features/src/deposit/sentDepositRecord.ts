/**
 * The detail sheet's view of a deposit this wallet just broadcast, before the SIPA sync loop fills
 * its record. It carries the figures the user was charged and upgrades field by field as
 * discovery, the sweep and the claim land in the store. Until discovery the address's record is a
 * placeholder, stamped from the manifest token before anything was sent there, so the merge keeps
 * the charged figures over a placeholder's and takes every other field the store holds.
 */
import type { SipaDeposit, DepositDisplayFacts } from "@obsidion/front-core/headless"
import type { Address, Hex } from "viem"

/**
 * A transfer the wallet broadcast to a deposit address, with what the caller needs to show the
 * deposit's progress before discovery fills its record.
 */
export interface SentDeposit {
  address: Address
  txHash: Hex
  /** Charged amount, base units of the sent token. */
  amountAtomic: bigint
  tokenSymbol: string
  tokenAddress: Address
  tokenDecimals: number
  walletName?: string
  walletAddress?: Hex
}

/**
 * Display-only stand-in for the deposit discovery has not recorded yet. It carries the quoted
 * fee in its row token's base units, the units a record's amounts are in, so it reproduces the charge.
 */
export function pendingDepositRecord(
  sent: SentDeposit,
  l1ChainId: number,
  facts: DepositDisplayFacts,
  now: number,
): SipaDeposit {
  return {
    sipaAddress: sent.address,
    phase: "funding",
    amountAtomic: sent.amountAtomic.toString(),
    fee: facts.sweepFeeAtomic.toString(),
    tokenSymbol: sent.tokenSymbol,
    tokenAddress: sent.tokenAddress,
    tokenDecimals: sent.tokenDecimals,
    l1ChainId,
    startTime: now,
    fundingTxHash: sent.txHash,
    walletName: sent.walletName,
    walletAddress: sent.walletAddress,
    // Note fields are unknown until discovery; this view never reaches the store.
    recipientL2Address: "",
    messageSecret: "",
    recipientHash: "",
    recoveryAddress: "",
  }
}

/** What a placeholder only guesses at. A USDC transfer must not come back reading as a DAI one. */
const PLACEHOLDER_FIELDS = ["amountAtomic", "tokenSymbol", "tokenDecimals", "tokenAddress", "phase"]

/** The phases a zero-amount record can be in before anything was sent to the address: resolution
 *  seeds one the moment it derives the address, and pooled discovery writes the other. */
const PLACEHOLDER_PHASES = ["resolved", "broadcast"]

/** Fields the store actually knows. A placeholder carries a zero amount in a phase that precedes
 *  any transfer. A zero amount in any other phase is settled, a recovered deposit among them, and
 *  keeps its own fields. */
function knownFields(stored: SipaDeposit): Partial<SipaDeposit> {
  const placeholder =
    PLACEHOLDER_PHASES.includes(stored.phase) && BigInt(stored.amountAtomic) === 0n
  const entries = Object.entries(stored).filter(([key, value]) => {
    if (value === undefined || value === null || value === "") return false
    return !(placeholder && PLACEHOLDER_FIELDS.includes(key))
  })
  return Object.fromEntries(entries) as Partial<SipaDeposit>
}

/** The charged figures under whatever the store has learned since. Undefined while the quote is
 *  still loading and the store holds nothing for the address. */
export function sentDepositRecord(
  sent: SentDeposit,
  stored: SipaDeposit | undefined,
  l1ChainId: number,
  facts: DepositDisplayFacts | undefined,
  now: number,
): SipaDeposit | undefined {
  if (!facts) return stored
  const pending = pendingDepositRecord(sent, l1ChainId, facts, now)
  return stored ? { ...pending, ...knownFields(stored) } : pending
}
