/**
 * A pot's deposit addresses, one family per member. Member i's stealth key derives from the link's
 * escrow secret and member i's address, so every link holder derives every member's addresses and
 * can tell whose address a deposit reached. The escrow itself never learns this: on chain a parked
 * deposit is an anonymous balance increase, and the attribution lives in each member's wallet.
 */
import type { SIPADepositRecord } from "@obsidion/front-core"
import { parseUnits } from "viem"
import { deriveSharedSecret, selfSipaNonce, type SipaK1Point } from "@obsidion/sdk"

export { potMemberStealthSecret } from "@obsidion/sdk"

/** How many past days of announcements are matched to members; a pot's addresses are minted while it is open. */
export const POT_SALT_DAY_WINDOW = 60
/** Slots are handed out in order per day, so this many empty slots in a row ends a day's scan. */
const SLOT_MISS_LIMIT = 2
const SLOT_SCAN_LIMIT = 64

/**
 * Which member each announced salt belongs to. An announcement's salt is the shared secret of the
 * announcing member's stealth key with the resolver's over its day and slot, so the index replays
 * every member's slots over the day window and keeps the salts that are on chain. Memoised on the
 * event count and the day: a quiet pot costs nothing after its first pass.
 */
export class PotSaltIndex {
  private key = ""
  private members = new Map<string, number>()

  constructor(
    private readonly resolverPublicKey: SipaK1Point,
    /** One stealth scalar per roster slot. */
    private readonly scalars: bigint[],
  ) {}

  index(salts: Set<string>, today: number): Map<string, number> {
    const key = `${salts.size}:${today}`
    if (key === this.key) return this.members
    const members = new Map<string, number>()
    if (salts.size > 0) {
      for (let day = today - POT_SALT_DAY_WINDOW; day <= today; day++) {
        if (day < 0) continue
        this.scalars.forEach((scalar, member) => {
          let misses = 0
          for (let slot = 0; slot < SLOT_SCAN_LIMIT && misses < SLOT_MISS_LIMIT; slot++) {
            const salt = deriveSharedSecret(
              this.resolverPublicKey,
              scalar,
              day,
              selfSipaNonce(slot),
            )
              .toString()
              .toLowerCase()
            if (salts.has(salt)) {
              members.set(salt, member)
              misses = 0
            } else {
              misses++
            }
          }
        })
      }
    }
    this.key = key
    this.members = members
    return members
  }
}

export interface PotDepositTally {
  /** Parked for the escrow, per roster slot: what a payout can assign. */
  byMember: bigint[]
  /** Funded or sweeping, per roster slot: on its way to the escrow. */
  inFlight: bigint[]
}

const PARKED = new Set<SIPADepositRecord["phase"]>(["claimed"])
const ON_THE_WAY = new Set<SIPADepositRecord["phase"]>(["funded", "sweeping", "pendingClaim"])

/**
 * The pot's deposits by address, per member, from this wallet's deposit records. A swept deposit
 * carries its credited amount; one still on L1 only its funded amount, in the token's units.
 */
export function potDepositTally(
  records: readonly SIPADepositRecord[],
  fragment: string,
  memberCount: number,
  decimals: number,
): PotDepositTally {
  const byMember = Array.from({ length: memberCount }, () => 0n)
  const inFlight = Array.from({ length: memberCount }, () => 0n)
  for (const r of records) {
    if (r.intent !== "pot" || r.potFragment !== fragment) continue
    const member = r.potMember ?? -1
    if (member < 0 || member >= memberCount) continue
    if (PARKED.has(r.phase)) {
      byMember[member] = byMember[member]! + (r.netAmount ? BigInt(r.netAmount) : 0n)
    } else if (ON_THE_WAY.has(r.phase)) {
      const amount = r.netAmount
        ? BigInt(r.netAmount)
        : parseUnits(r.amount || "0", r.tokenDecimals ?? decimals)
      inFlight[member] = inFlight[member]! + amount
    }
  }
  return { byMember, inFlight }
}
