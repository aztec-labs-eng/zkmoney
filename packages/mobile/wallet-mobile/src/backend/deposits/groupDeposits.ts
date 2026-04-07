/**
 * groupDeposits — Buckets DepositRecords by their source wallet identity.
 *
 * Source wallet = (walletName, walletAddress). Provider is the primary
 * discriminator: the same EOA connected via MetaMask vs Coinbase Wallet
 * produces two distinct groups, since they're functionally different
 * connections from the user's perspective.
 *
 * Records missing walletName or walletAddress fall into a single "unknown"
 * bucket so legacy data (pre-field) doesn't crash the grouper or get
 * incorrectly merged with valid records.
 */

import type { DepositRecord } from "./DepositStore"

export interface DepositGroup {
  /** Stable composite key — "{walletNameLower}|{walletAddressLower}". */
  key: string
  walletName: string
  walletAddress: string
  walletImageUrl?: string
  /** Members, sorted newest-first by startTime. */
  deposits: DepositRecord[]
  /** startTime of the newest member, used to sort groups against each other. */
  startTime: number
}

const UNKNOWN = "unknown"

function makeKey(walletName: string | undefined, walletAddress: string | undefined): string {
  return `${(walletName ?? UNKNOWN).toLowerCase()}|${(walletAddress ?? UNKNOWN).toLowerCase()}`
}

export function groupDeposits(records: DepositRecord[]): DepositGroup[] {
  const groups = new Map<string, DepositGroup>()

  for (const record of records) {
    const key = makeKey(record.walletName, record.walletAddress)
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        walletName: record.walletName ?? UNKNOWN,
        walletAddress: record.walletAddress ?? UNKNOWN,
        walletImageUrl: record.walletImageUrl,
        deposits: [],
        startTime: 0,
      }
      groups.set(key, group)
    }
    group.deposits.push(record)
    if (record.startTime > group.startTime) {
      group.startTime = record.startTime
      // Prefer the newest record's image URL — wallet branding could change
      // and the most recent deposit reflects the current logo.
      if (record.walletImageUrl) group.walletImageUrl = record.walletImageUrl
    }
  }

  for (const group of groups.values()) {
    group.deposits.sort((a, b) => b.startTime - a.startTime)
  }

  return Array.from(groups.values()).sort((a, b) => b.startTime - a.startTime)
}

export function findGroupForDeposit(
  groups: DepositGroup[],
  depositAddress: string,
): DepositGroup | null {
  const target = depositAddress.toLowerCase()
  for (const group of groups) {
    if (group.deposits.some((d) => d.depositAddress.toLowerCase() === target)) {
      return group
    }
  }
  return null
}
