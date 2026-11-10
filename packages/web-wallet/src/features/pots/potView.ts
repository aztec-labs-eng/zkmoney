/** What the pot screens read off a pot's record and its chain state. */
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  AMOUNT_MAX_DECIMALS,
  decimalPlaces,
  decodePotInvite,
  encodePotInvite,
  isDecimalAmount,
  type PotInvite,
  type PotRecord,
} from "@obsidion/front-core"
import { parseUnits } from "viem"

/** Where a pot's screen lives. */
export const potPath = (address: string) => `/pots/${address.toLowerCase()}`

/** The path an invite link opens, its invite in the fragment. */
export const JOIN_PATH = "/pots/join"

/** Typed dollars as base units; undefined for text that is no positive amount. */
export function typedAmount(text: string, decimals: number): bigint | undefined {
  if (!isDecimalAmount(text) || decimalPlaces(text) > AMOUNT_MAX_DECIMALS) return undefined
  const atomic = parseUnits(text, decimals)
  return atomic > 0n ? atomic : undefined
}

/** The link that hands `invite`, one of the record's, to a friend. */
export function potInviteUrl(origin: string, record: PotRecord, invite: string): string {
  const fragment = encodePotInvite({
    classId: Fr.fromHexString(record.classId),
    chainId: record.chainId,
    rollupVersion: record.rollupVersion,
    potSecret: Fr.fromHexString(record.secret),
    inviteSecret: Fr.fromHexString(invite),
    name: record.name,
  })
  return `${origin}${JOIN_PATH}#${fragment}`
}

/** The invite a join link's fragment carries; undefined for one that carries none. */
export function inviteOf(hash: string): PotInvite | undefined {
  try {
    return decodePotInvite(hash.replace(/^#/, ""))
  } catch {
    // A link that does not read opens no pot.
    return undefined
  }
}

/** `Dec 9, 2026`, for unix seconds. */
export const potDate = (seconds: bigint): string =>
  new Date(Number(seconds) * 1000).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  })

/**
 * The unix seconds a `YYYY-MM-DD` date input names: the end of that day, here. Undefined while the
 * input names no day, as when it is cleared or half typed.
 */
export function endOfDay(day: string): bigint | undefined {
  const ms = new Date(`${day}T23:59:59`).getTime()
  return Number.isNaN(ms) ? undefined : BigInt(Math.floor(ms / 1000))
}

/** A date input's value `days` from `nowMs`. */
export function dayFrom(nowMs: number, days: number): string {
  const d = new Date(nowMs + days * 86_400_000)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
