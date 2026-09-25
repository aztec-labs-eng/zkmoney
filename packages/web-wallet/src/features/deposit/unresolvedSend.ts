/**
 * A desktop deposit whose send was approved but never reported a hash. The browser wallet may still send it, so the
 * deposit screen holds new funding until that address shows up or the user chooses to start again. The marker is
 * wallet state: it lives in the active rollup's partition, one per account, and is read when the deposit screen
 * mounts, so it survives a reload and reaches a tab opened later. A screen already open in another tab does not
 * see a change until it mounts again.
 */
import type { Address } from "viem"
import { rollupStorage } from "../../platform/storage/rollupStorage"

export interface UnresolvedSend {
  address: Address
  /** Epoch ms when the wait ended without a hash. */
  at: number
}

const key = (network: string, account: string) =>
  `webwallet.deposit.unresolved-send.${network}.${account.toLowerCase()}`

export function loadUnresolvedSend(network: string, account: string): UnresolvedSend | undefined {
  try {
    const raw = rollupStorage.getItem(key(network, account))
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Partial<UnresolvedSend>
    return typeof parsed.address === "string" && typeof parsed.at === "number"
      ? { address: parsed.address as Address, at: parsed.at }
      : undefined
  } catch {
    return undefined
  }
}

export function saveUnresolvedSend(network: string, account: string, send: UnresolvedSend): void {
  try {
    rollupStorage.setItem(key(network, account), JSON.stringify(send))
  } catch (err) {
    console.warn("[deposit] could not keep the unresolved send", err)
  }
}

export function clearUnresolvedSend(network: string, account: string): void {
  try {
    rollupStorage.removeItem(key(network, account))
  } catch {
    // Nothing kept, nothing to clear.
  }
}
