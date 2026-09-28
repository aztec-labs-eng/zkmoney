/**
 * A desktop deposit whose send was approved but has no known hash. The browser wallet may still send it, so the
 * deposit screen holds new funding until funds reach that address or the user chooses to start again. The marker is
 * written and read back before each approval, so an approval never happens without it, and an approval never
 * replaces the hold of another send. It is wallet state: it lives in the active rollup's wallet database, one per
 * account, and is read when the deposit screen mounts, so it survives a reload and reaches a tab opened later. A
 * screen already open in another tab does not see a change until it mounts again or approves a send. An approval
 * waits for the database to hold the marker, and a hold reads as cleared only once its removal is saved; without a
 * persistent database (no OPFS) no desktop send is approved, since a reload would lose the hold.
 */
import type { Address } from "viem"
import { walletStorage, walletStoreIsPersistent } from "../../platform/storage/walletStorage"

export interface UnresolvedSend {
  address: Address
  /** Epoch ms of the approval. */
  at: number
  /** The desktop submission approved; every approval of one submission carries the same id. */
  submission?: string
}

/** `unreadable`: something is stored but cannot be read, so a hold may exist. */
export type UnresolvedSendState =
  | { status: "none" }
  | { status: "held"; send: UnresolvedSend }
  | { status: "unreadable" }

/** Another send's marker is saved, or one that cannot be read: approving would drop its hold. */
export class UnresolvedSendHeldError extends Error {
  constructor() {
    super("Another deposit from your browser wallet may still be sent.")
    this.name = "UnresolvedSendHeldError"
  }
}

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
    raw = walletStorage.getItem(key(network, account))
  } catch {
    return { status: "unreadable" }
  }
  if (raw === null) return { status: "none" }
  try {
    const parsed = JSON.parse(raw) as Partial<UnresolvedSend>
    if (typeof parsed.address === "string" && typeof parsed.at === "number") {
      const send: UnresolvedSend = { address: parsed.address as Address, at: parsed.at }
      if (typeof parsed.submission === "string") send.submission = parsed.submission
      return { status: "held", send }
    }
  } catch {
    // Falls through: stored but not a marker this wallet wrote.
  }
  return { status: "unreadable" }
}

/**
 * Saves the marker and resolves once the database holds it. Rejects with `UnresolvedSendHeldError` rather than
 * replace another submission's marker, and with `UnresolvedSendStorageError` when the database cannot keep it, or is
 * memory-only and would lose it on reload.
 */
export async function holdUnresolvedSend(
  network: string,
  account: string,
  send: UnresolvedSend,
): Promise<void> {
  const saved = readUnresolvedSend(network, account)
  if (
    saved.status === "unreadable" ||
    (saved.status === "held" && (!send.submission || saved.send.submission !== send.submission))
  ) {
    throw new UnresolvedSendHeldError()
  }
  try {
    if (!walletStoreIsPersistent()) throw new Error("the wallet database is memory-only")
    await walletStorage.commitItem(key(network, account), JSON.stringify(send))
  } catch (err) {
    throw new UnresolvedSendStorageError(err)
  }
}

/** Removes the marker; resolves once the database no longer holds it, else rejects with `UnresolvedSendStorageError`. */
export async function clearUnresolvedSend(network: string, account: string): Promise<void> {
  try {
    await walletStorage.commitRemove(key(network, account))
  } catch (err) {
    throw new UnresolvedSendStorageError(err)
  }
}
