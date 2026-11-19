/**
 * Payment roulette on a split request. Prototype rules:
 *
 * - The link's amount is one share; `?roulette=<players>` makes the split a table of that many
 *   seats, so the bill is share × players.
 * - Each player locks the whole bill with the requester. Once every seat is taken, one seat loses:
 *   the requester keeps that lock as the bill and sends every other lock back.
 * - Seats are signed records on the link locator, under a key every holder of the link derives
 *   from the request id, so every player reads the same table.
 * - The loser is sha256(request id ‖ each seat's lock tx hash, in seat order) mod players. Nobody
 *   knows the last lock's hash before it is sent, and anyone can recompute the pick.
 */
import { hexToBytes, sha256, stringToBytes } from "viem"
import { linkKeyFromSecret, type LinkKey } from "@obsidion/sdk"

export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 8

/** The seat count a landing URL's query asks for, or undefined when it is no roulette. */
export function roulettePlayers(search: string): number | undefined {
  const raw = new URLSearchParams(search).get("roulette")
  if (raw === null || !/^\d+$/.test(raw)) return undefined
  const players = Number(raw)
  return players >= MIN_PLAYERS && players <= MAX_PLAYERS ? players : undefined
}

/** What each player locks: the whole bill. */
export function lockAtomic(shareAtomic: bigint, players: number): bigint {
  return shareAtomic * BigInt(players)
}

/** The key that signs and finds a table's seats; the link's request id is its only input. */
export function tableKey(requestId: string): LinkKey {
  return linkKeyFromSecret(hexToBytes(sha256(stringToBytes(`zk.money roulette v1 ${requestId}`))))
}

export interface Seat {
  tag: string
  /** The lock's L2 tx hash. */
  lockTx: string
}

export function encodeSeat(seat: Seat): Uint8Array {
  return stringToBytes(JSON.stringify({ v: 1, tag: seat.tag, tx: seat.lockTx }))
}

export function decodeSeat(bytes: Uint8Array): Seat | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes))
    if (typeof value !== "object" || value === null) return undefined
    const { v, tag, tx } = value as Record<string, unknown>
    if (v !== 1 || typeof tag !== "string" || !tag) return undefined
    if (typeof tx !== "string" || !/^0x[0-9a-f]{64}$/i.test(tx)) return undefined
    return { tag, lockTx: tx.toLowerCase() }
  } catch {
    return undefined
  }
}

export type Table =
  | { phase: "open"; seats: Seat[]; players: number }
  | { phase: "spun"; seats: Seat[]; players: number; loser: number; digest: string }

/**
 * The table from its seat records in chain order: each tag's first seat, up to `players` of
 * them. A record past the last seat is not in the game.
 */
export function readTable(requestId: string, records: Uint8Array[], players: number): Table {
  const seats: Seat[] = []
  for (const bytes of records) {
    const seat = decodeSeat(bytes)
    if (!seat || seats.some((s) => s.tag === seat.tag)) continue
    seats.push(seat)
    if (seats.length === players) break
  }
  if (seats.length < players) return { phase: "open", seats, players }
  const digest = spinDigest(requestId, seats)
  return { phase: "spun", seats, players, loser: Number(BigInt(digest) % BigInt(players)), digest }
}

export function spinDigest(requestId: string, seats: Seat[]): string {
  const parts = [
    stringToBytes(requestId),
    ...seats.map((s) => hexToBytes(s.lockTx as `0x${string}`)),
  ]
  const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) {
    joined.set(part, at)
    at += part.length
  }
  return sha256(joined)
}
