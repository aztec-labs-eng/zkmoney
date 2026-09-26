/**
 * A desktop deposit whose send was approved but has no known hash. The browser wallet may still send it, so the
 * deposit screen holds new funding until funds reach that address or the user chooses to start again. The marker is
 * written and read back before each approval, so an approval never happens without it. It is wallet state: it lives
 * in the active rollup's partition, one per account, and is read when the deposit screen mounts, so it survives a
 * reload and reaches a tab opened later. A screen already open in another tab does not see a change until it
 * mounts again.
 */
import type { Address } from "viem"
import { rollupStorage } from "../../platform/storage/rollupStorage"

export interface UnresolvedSend {
  address: Address
  /** Epoch ms of the approval. */
  at: number
}

/** `unreadable`: something is stored but cannot be read, so a hold may exist. */
export type UnresolvedSendState =
  | { status: "none" }
  | { status: "held"; send: UnresolvedSend }
  | { status: "unreadable" }

/** This browser could not keep, or could not remove, the marker. */
export class UnresolvedSendStorageError extends Error {
  constructor(cause?: unknown) {
    super("This browser couldn't save the deposit's progress.", { cause })
    this.name = "UnresolvedSendStorageError"
  }
}

const key = (network: string, account: string) =>
  `webwallet.deposit.unresolved-send.${network}.${account.toLowerCase()}`

export function readUnresolvedSend(network: string, account: string): UnresolvedSendState {
  let raw: string | null
  try {
    raw = rollupStorage.getItem(key(network, account))
  } catch {
    return { status: "unreadable" }
  }
  if (raw === null) return { status: "none" }
  try {
    const parsed = JSON.parse(raw) as Partial<UnresolvedSend>
    if (typeof parsed.address === "string" && typeof parsed.at === "number") {
      return { status: "held", send: { address: parsed.address as Address, at: parsed.at } }
    }
  } catch {
    // Falls through: stored but not a marker this wallet wrote.
  }
  return { status: "unreadable" }
}

/** Writes the marker and reads it back. Throws `UnresolvedSendStorageError` unless it is kept. */
export function holdUnresolvedSend(network: string, account: string, send: UnresolvedSend): void {
  const value = JSON.stringify(send)
  try {
    rollupStorage.setItem(key(network, account), value)
    if (rollupStorage.getItem(key(network, account)) === value) return
  } catch (err) {
    throw new UnresolvedSendStorageError(err)
  }
  throw new UnresolvedSendStorageError()
}

/** Removes the marker. Throws `UnresolvedSendStorageError` if it is still there. */
export function clearUnresolvedSend(network: string, account: string): void {
  try {
    rollupStorage.removeItem(key(network, account))
    if (rollupStorage.getItem(key(network, account)) === null) return
  } catch (err) {
    throw new UnresolvedSendStorageError(err)
  }
  throw new UnresolvedSendStorageError()
}
