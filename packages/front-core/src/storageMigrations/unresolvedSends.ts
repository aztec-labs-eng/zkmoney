/**
 * Storage migration: the desktop-send marker older builds saved under the page's root. Remove when
 * no supported build older than the one that writes `acct/unresolved-send` v1 remains.
 */
import type { Write } from "../engine/store/database"
import { WalletError } from "../engine/errors"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"
import type { UnresolvedSend } from "../engine/registration/unresolvedSends"

function carried(raw: string, hold: UnresolvedSend["id"]): UnresolvedSend | undefined {
  let parsed: Partial<UnresolvedSend> | null
  try {
    parsed = decodeRecord(raw) as Partial<UnresolvedSend> | null
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed.address !== "string" || typeof parsed.at !== "number")
    return undefined
  const send: UnresolvedSend = { id: hold, address: parsed.address, at: parsed.at }
  if (typeof parsed.submission === "string") send.submission = parsed.submission
  return send
}

export async function migrateUnresolvedSends(
  from: number | undefined,
  w: Write,
  {
    prefix,
    hold,
    legacyKey,
  }: { prefix: string; hold: UnresolvedSend["id"]; legacyKey?: () => string | undefined },
): Promise<void> {
  if (from !== undefined)
    throw new WalletError("invariant", `unresolvedSends: unknown version ${from}`)
  const key = legacyKey?.()
  if (!key) return
  const raw = await w.get(key)
  if (raw === undefined) return
  const send = carried(raw, hold)
  if (send) w.put(`${prefix}/${hold}`, encodeRecord(send))
  w.remove(key)
}
