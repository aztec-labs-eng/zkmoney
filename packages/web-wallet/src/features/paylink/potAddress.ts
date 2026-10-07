/**
 * The deposit address a member's pot view shows: always one, fresh per deposit. The address stays
 * until funds reach it, then the next view derives another; a reload finds the same one.
 */
import { isUnfundedSipaDeposit, type SIPADepositRecord } from "@obsidion/front-core"
import { walletStorage } from "../../platform/storage/walletStorage"

export function potAddressKey(network: string, escrow: string, memberIndex: number): string {
  // v2: addresses tagged as the escrow and recovering to the member's derived account.
  return `webwallet.pot.v2.${network}.${escrow.toLowerCase()}.m${memberIndex}`
}

/** The stored address while nothing has reached it; null once funds were seen or nothing is stored. */
export function currentPotAddress(
  key: string,
  records: readonly SIPADepositRecord[],
): string | null {
  const stored = walletStorage.getItem(key)
  if (!stored) return null
  const record = records.find((r) => r.sipaAddress.toLowerCase() === stored.toLowerCase())
  return record && isUnfundedSipaDeposit(record) ? stored : null
}

export function rememberPotAddress(key: string, address: string): Promise<void> {
  return walletStorage.commitItem(key, address)
}
