/**
 * Pot money no transaction row records, for the activity feed: an add from Ethereum to a pot that
 * saves, and what a pot that saves paid into this balance. Also which proposal this device ran, so a
 * payout from a DAI pot can say what it was.
 */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { SplitLinkEnded } from "@obsidion/core/types"
import type { PotAction } from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"
import { money } from "../../../utils/money"
import { sanitizePotName } from "../../potName"
import type { IStorageAdapter } from "../../storages/adapter"
import { RecordStorage } from "../bridge/RecordStorage"

/** Why a pot paid this account. */
export type PotPayoutReason = "payout" | "refund" | "pay"

interface PotActivityBase {
  /** `<kind>:<key>`; see the record constructors. */
  id: string
  /** Ms. */
  at: number
  /** Absent on a payment from a pot this wallet is not in. */
  potAddress?: string
  potName?: string
  fragment?: string
}

/** DAI sent from Ethereum to this member's address for a pot that saves, once it reached the pot. */
export interface PotEthAddRecord extends PotActivityBase {
  kind: "ethAdd"
  /** DAI base units, at the share price when it arrived. */
  amount: string
  escrow: string
  txHash?: string
}

/** DAI a pot that saves paid into this balance. */
export interface PotPayoutRecord extends PotActivityBase {
  kind: "payout"
  /** DAI base units. */
  amount: string
  reason?: PotPayoutReason
  txHash?: string
}

/** A proposal run or push this device sent, by its tx hash. */
export interface PotRunRecord extends PotActivityBase {
  kind: "run"
  txHash: string
  reason: PotPayoutReason
}

/** A private donation this device made: the one-time relay it paid, so its send row names the pot. */
export interface PotDonationRecord extends PotActivityBase {
  kind: "donation"
  relay: string
}

export type PotActivityRecord = PotEthAddRecord | PotPayoutRecord | PotRunRecord | PotDonationRecord
export type PotMoneyRecord = PotEthAddRecord | PotPayoutRecord

export const potEthAddId = (potAddress: string, leafIndex: bigint | string) =>
  `ethAdd:${potAddress.toLowerCase()}:${leafIndex}`
export const potPayoutId = (portal: string, inboxIndex: bigint | string) =>
  `payout:${portal.toLowerCase()}:${inboxIndex}`
export const potRunId = (txHash: string) => `run:${txHash.toLowerCase()}`
export const potDonationId = (relay: string) => `donation:${relay.toLowerCase()}`

const STORAGE_KEY = "@obsidion/pots/activity"

export class PotActivityStore extends RecordStorage<PotActivityRecord> {
  private static instance: PotActivityStore | null = null

  static get(storage?: IStorageAdapter): PotActivityStore {
    if (!PotActivityStore.instance) {
      if (!storage) throw new Error("First call to get requires a storage adapter")
      PotActivityStore.instance = new PotActivityStore(storage)
    }
    return PotActivityStore.instance
  }

  static resetForTests(): void {
    PotActivityStore.instance = null
  }

  constructor(storage: IStorageAdapter) {
    super({
      storage,
      storageKey: STORAGE_KEY,
      keyOf: (record) => record.id,
      sortBy: (record) => record.at,
      label: "PotActivityStore",
    })
  }

  /** Writes `record` unless one with its id is stored. */
  async add(record: PotActivityRecord): Promise<void> {
    await this.updateRecord(record.id, (current) => (current ? null : record))
  }

  /** What a run this device sent paid, by its tx hash. */
  reasonFor(txHash: string): PotPayoutReason | undefined {
    const record = this.getByKey(potRunId(txHash))
    return record?.kind === "run" ? record.reason : undefined
  }
}

/** What a proposal's own tx, and the pushes after it, pay out as; undefined where nothing is paid. */
export function potRunReason(action: PotAction): PotPayoutReason | undefined {
  if (action === "pay") return "pay"
  if (action === "close") return "payout"
  if (action === "refund" || action === "sweep") return "refund"
  return undefined
}

/** What a push pays out as: a payout once the pot closed, else money going back to the members. */
export const potPushReason = (ended: SplitLinkEnded | null | undefined): PotPayoutReason =>
  ended === "closed" ? "payout" : "refund"

const PAYOUT_LINE: Record<PotPayoutReason, string> = {
  payout: "Pot payout",
  refund: "Pot refund",
  pay: "Paid from pot",
}

export const POT_ADD_LINE = "Added to pot"
export const POT_DONATION_LINE = "Donated privately"
export const POT_ETH_ADD_LINE = "Added from Ethereum"
export const POT_STARTED_LINE = "Started"

/** The line under a pot's name for money it paid this account; "From pot" when the reason is not known. */
export const potPayoutLine = (reason?: PotPayoutReason): string =>
  reason ? PAYOUT_LINE[reason] : "From pot"

/** A pot row's title: its name, else "Pot". */
export const potTitle = (name?: string): string => sanitizePotName(name) ?? "Pot"

export interface PotRowView {
  title: string
  line: string
  /** A payout carries "+": it reaches the balance. An add shows the figure unsigned. */
  amount: string
  direction: "in" | "out"
}

export function potMoneyRowView(record: PotMoneyRecord): PotRowView {
  const figure = money(BigInt(record.amount), DEFAULT_DECIMALS)
  if (record.kind === "ethAdd") {
    return {
      title: potTitle(record.potName),
      line: POT_ETH_ADD_LINE,
      amount: figure,
      direction: "out",
    }
  }
  return {
    title: potTitle(record.potName),
    line: potPayoutLine(record.reason),
    amount: `+${figure}`,
    direction: "in",
  }
}

/**
 * Whether the tx that made an arrival ran one of `escrows`: an escrow's run moves its DAI out, so
 * its address is the emitter or an indexed topic of some log on the receipt.
 */
export async function arrivalRanEscrow(
  client: Pick<PublicClient, "getTransactionReceipt">,
  txHash: Hex,
  escrows: Address[],
): Promise<Address | undefined> {
  if (escrows.length === 0) return undefined
  const receipt = await client.getTransactionReceipt({ hash: txHash })
  const padded = (a: Address) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`
  return escrows.find((escrow) => {
    const topic = padded(escrow)
    return receipt.logs.some(
      (log) =>
        log.address.toLowerCase() === escrow.toLowerCase() ||
        log.topics.some((t) => t?.toLowerCase() === topic),
    )
  })
}
