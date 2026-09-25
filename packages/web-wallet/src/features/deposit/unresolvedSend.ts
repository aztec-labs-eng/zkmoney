/**
 * A desktop deposit whose send was approved but never reported a hash. The browser wallet may still send it, so the
 * deposit screen holds new funding until that address shows up or the user chooses to start again. Kept per network
 * and account so a reload or another tab does not forget it.
 */
import type { Address } from "viem"

export interface UnresolvedSend {
  address: Address
  /** Epoch ms when the wait ended without a hash. */
  at: number
}

const key = (network: string, account: string) =>
  `webwallet.deposit.unresolved-send.${network}.${account.toLowerCase()}`

export function loadUnresolvedSend(network: string, account: string): UnresolvedSend | undefined {
  try {
    const raw = localStorage.getItem(key(network, account))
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
    localStorage.setItem(key(network, account), JSON.stringify(send))
  } catch (err) {
    console.warn("[deposit] could not keep the unresolved send", err)
  }
}

export function clearUnresolvedSend(network: string, account: string): void {
  try {
    localStorage.removeItem(key(network, account))
  } catch {
    // Nothing kept, nothing to clear.
  }
}
