import type { Address, Hex, PublicClient } from "viem"
import type { FrozenDepositDescriptor } from "@obsidion/core/types"
import { observeSipas } from "../../oxide/sipaObservation"
import { WalletError } from "../../engine/errors"

export interface RefundableSipaSource {
  sipaAddress: string
  recipientL2Address: string
  messageSecret: string
  recipientCommitment: string
  direct?: boolean
}

export interface RefundableSipaEvent {
  messageSecret: string
  resweepable: boolean
  intentHash?: string
}

export interface RefundableDeposit {
  sipaAddress: string
  l2Recipient: string
  messageSecret: string
  messageKey: Hex
  messageLeafIndex: bigint
  amount: bigint
  sweepBlockNumber: bigint
}

export interface InTransitSipaDeposit {
  source: RefundableSipaSource
  balance: bigint
}

export interface RefundableDepositScan {
  refundable: RefundableDeposit[]
  inTransit: InTransitSipaDeposit[]
}

export interface RefundScanTarget {
  publicClient: PublicClient
  portal: Address
  token: Address
  fromBlock: bigint
  head: bigint
}

export async function scanRefundableDeposits(
  target: RefundScanTarget,
  sources: readonly RefundableSipaSource[],
  consumed?: (deposits: readonly RefundableDeposit[]) => Promise<boolean[]>,
): Promise<RefundableDepositScan> {
  if (!sources.length) return { refundable: [], inTransit: [] }
  const { observed, strays } = await observeSipas(target.publicClient, {
    portals: [target.portal],
    tokens: [target.token],
    head: target.head,
    subjects: sources.map((source) => ({
      address: source.sipaAddress as Address,
      commitment: source.recipientCommitment as Hex,
      fromBlock: target.fromBlock,
      inflows: false,
      ...(source.direct ? { direct: true } : {}),
    })),
  })
  if (strays.length)
    throw new WalletError(
      "scan.incomplete",
      `${strays.length} portal deposit(s) to this account came from SIPAs it did not derive`,
    )
  const deposits: RefundableDeposit[] = []
  const inTransit: InTransitSipaDeposit[] = []
  for (const source of sources) {
    const seen = observed.get(source.sipaAddress.toLowerCase())
    if (!seen) throw new WalletError("scan.incomplete", `${source.sipaAddress} was not observed`)
    if (!source.direct) {
      const balance = seen.balances?.get(target.token.toLowerCase())
      if (balance === undefined)
        throw new WalletError("scan.incomplete", `${source.sipaAddress}'s balance was not read`)
      if (balance > 0n) inTransit.push({ source, balance })
    }
    for (const sweep of seen.sweeps)
      deposits.push({
        sipaAddress: source.sipaAddress,
        l2Recipient: source.recipientL2Address,
        messageSecret: source.messageSecret,
        messageKey: sweep.messageKey,
        messageLeafIndex: sweep.index,
        amount: sweep.amount,
        sweepBlockNumber: sweep.blockNumber,
      })
  }
  const spent = consumed && deposits.length ? await consumed(deposits) : []
  return { refundable: deposits.filter((_, i) => !spent[i]), inTransit }
}

export async function scanSweptDeposits(
  target: RefundScanTarget,
  sources: readonly RefundableSipaSource[],
): Promise<{ descriptors: FrozenDepositDescriptor[]; inTransit: InTransitSipaDeposit[] }> {
  const scan = await scanRefundableDeposits(target, sources)
  return {
    descriptors: scan.refundable.map((deposit) => ({
      messageKey: deposit.messageKey,
      messageLeafIndex: String(deposit.messageLeafIndex),
      l1BlockNumber: String(deposit.sweepBlockNumber),
      sharedSecretSalt: deposit.messageSecret,
      amount: String(deposit.amount),
    })),
    inTransit: scan.inTransit,
  }
}
