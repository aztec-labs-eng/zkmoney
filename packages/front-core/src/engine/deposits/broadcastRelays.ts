import { REGISTERED_REQUEST_LIFETIME_S } from "@obsidion/sdk"
import type { Address, Hex } from "viem"

/** The latest relay request a landed broadcast made for one token of an address. */
export interface BroadcastRelay {
  /** Lowercase. */
  token: Address
  /** Its key on the `RelayExecutor`. */
  requestId: Hex
  /** The L1 time after which no relayer can run it, in seconds. */
  deadline: number
  /** The requests for the token that went unrun before it. */
  attempt: number
}

/** How long past its deadline a request still counts as able to run: the device's clock is not L1's. */
export const RELAY_EXPIRY_MARGIN_MS = 10 * 60_000

/**
 * How long a sweep or a release with no request on record waits before this device requests it: one
 * that another device made can run that long.
 */
export const UNRECORDED_REQUEST_WAIT_MS =
  Number(REGISTERED_REQUEST_LIFETIME_S) * 1000 + RELAY_EXPIRY_MARGIN_MS

const sameToken = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** `earlier` with each token of `sent` taking `sent`'s request. */
export function mergeRelays(
  earlier: readonly BroadcastRelay[] | undefined,
  sent: readonly BroadcastRelay[],
): BroadcastRelay[] {
  const kept = (earlier ?? []).filter(
    (relay) => !sent.some((next) => sameToken(next.token, relay.token)),
  )
  return [...kept, ...sent]
}

/** Whether the request with `deadline`, in seconds, can no longer run at `now`, in ms. */
export function relayExpired({ deadline }: { deadline: number }, now: number): boolean {
  return now > deadline * 1000 + RELAY_EXPIRY_MARGIN_MS
}

/** Whether `relay` has neither run nor expired at `now`, in ms. */
export function relayOpen(
  relay: BroadcastRelay,
  ran: (requestId: Hex) => boolean,
  now: number,
): boolean {
  return !ran(relay.requestId) && !relayExpired(relay, now)
}

/**
 * What a token that an address holds needs at `now`, in ms: a request, as the one after `attempt`
 * unrun ones, or nothing while its request is open. `ran` says whether a request has a receipt
 * on L1: funds held after it ran arrived after it.
 */
function relayNeed(
  relays: readonly BroadcastRelay[] | undefined,
  token: Address,
  ran: (requestId: Hex) => boolean,
  now: number,
): { attempt: number } | undefined {
  const relay = relays?.find((entry) => sameToken(entry.token, token))
  if (!relay || ran(relay.requestId)) return { attempt: 0 }
  return relayOpen(relay, ran, now) ? undefined : { attempt: relay.attempt + 1 }
}

/** The tokens of `held` that need a request at `now`, each with the attempt its request is. */
export function relaysOwed(
  relays: readonly BroadcastRelay[] | undefined,
  held: readonly Address[],
  ran: (requestId: Hex) => boolean,
  now: number,
): { token: Address; attempt: number }[] {
  return held.flatMap((token) => {
    const need = relayNeed(relays, token, ran, now)
    return need ? [{ token, attempt: need.attempt }] : []
  })
}

/**
 * `relaysOwed` for a registration's address: nothing while any of `relays` is open. The name
 * registers once, so one sweep of the address can land, and a second request would hold as much
 * again of an allowance that pays for few of them and refills monthly.
 */
export function registrationRelaysOwed(
  relays: readonly BroadcastRelay[] | undefined,
  held: readonly Address[],
  ran: (requestId: Hex) => boolean,
  now: number,
): { token: Address; attempt: number }[] {
  const open = (relays ?? []).some((relay) => relayOpen(relay, ran, now))
  return open ? [] : relaysOwed(relays, held, ran, now)
}
