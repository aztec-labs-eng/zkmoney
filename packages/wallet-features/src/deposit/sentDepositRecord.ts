import type { SipaDeposit, DepositDisplayFacts } from "@obsidion/front-core/headless"
import type { Address, Hex } from "viem"

export interface SentDeposit {
  address: Address
  txHash: Hex
  amountAtomic: bigint
  tokenSymbol: string
  tokenAddress: Address
  tokenDecimals: number
  walletName?: string
  walletAddress?: Hex
}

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
    recipientL2Address: "",
    messageSecret: "",
    recipientHash: "",
    recoveryAddress: "",
  }
}

const PLACEHOLDER_FIELDS = ["amountAtomic", "tokenSymbol", "tokenDecimals", "tokenAddress", "phase"]

const PLACEHOLDER_PHASES = ["resolved", "broadcast"]

function knownFields(stored: SipaDeposit): Partial<SipaDeposit> {
  const placeholder =
    PLACEHOLDER_PHASES.includes(stored.phase) && BigInt(stored.amountAtomic) === 0n
  const entries = Object.entries(stored).filter(([key, value]) => {
    if (value === undefined || value === null || value === "") return false
    return !(placeholder && PLACEHOLDER_FIELDS.includes(key))
  })
  return Object.fromEntries(entries) as Partial<SipaDeposit>
}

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
