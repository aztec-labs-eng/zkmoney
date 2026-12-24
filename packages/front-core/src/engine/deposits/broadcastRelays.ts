import type { Address, Hex } from "viem"

/** The latest relay request a landed broadcast made for one token of an address. */
export interface BroadcastRelay {
  /** Lowercase. */
  token: Address
  /** Its key on the `RelayExecutor`. */
  requestId: Hex
  /** The L1 time after which no relayer can run it, in seconds. */
  deadline: number
  /** The requests for the token that expired unrun before it. */
  attempt: number
}

/** How long past its deadline a request still counts as able to run: the device's clock is not L1's. */
export const RELAY_EXPIRY_MARGIN_MS = 10 * 60_000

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

/** Whether `relay` has neither run nor expired at `now`, in ms. */
export function relayLive(
  relay: BroadcastRelay,
  ran: (requestId: Hex) => boolean,
  now: number,
): boolean {
  return !ran(relay.requestId) && now <= relay.deadline * 1000 + RELAY_EXPIRY_MARGIN_MS
}

/**
 * What a token that an address holds needs at `now`, in ms: a request, as the one after `attempt`
 * expired ones, or nothing while its request can still run. `ran` says whether a request has a
 * receipt on L1: funds held after it ran arrived after it.
 */
export function relayNeed(
  relays: readonly BroadcastRelay[] | undefined,
  token: Address,
  ran: (requestId: Hex) => boolean,
  now: number,
): { attempt: number } | undefined {
  const relay = relays?.find((entry) => sameToken(entry.token, token))
  if (!relay || ran(relay.requestId)) return { attempt: 0 }
  return relayLive(relay, ran, now) ? undefined : { attempt: relay.attempt + 1 }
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
