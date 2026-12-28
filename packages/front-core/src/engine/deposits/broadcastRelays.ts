import type { Address, Hex } from "viem"

/** The latest relay request a landed broadcast made for one token of an address. */
export interface BroadcastRelay {
  /** Lowercase. */
  token: Address
  /** Its key on the `RelayExecutor`. */
  requestId: Hex
  /** When it was made, in ms. */
  requestedAt: number
  /** The L1 time after which no relayer can run it, in seconds. */
  deadline: number
  /** The requests for the token that went unrun before it. */
  attempt: number
}

/** How long past its deadline a request still counts as able to run: the device's clock is not L1's. */
export const RELAY_EXPIRY_MARGIN_MS = 10 * 60_000

/** How long a funded address may wait for a relayer before its sweep is requested again. */
export const SWEEP_OVERDUE_MS = 60 * 60_000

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

/**
 * Whether the wallet still waits for `relay` at `now`, in ms: it has neither run nor expired, and a
 * first request is not `SWEEP_OVERDUE_MS` old. No read tells a request that cannot run, such as one
 * whose tx a reorg dropped, from one no relayer has run yet.
 */
export function relayAwaited(
  relay: BroadcastRelay,
  ran: (requestId: Hex) => boolean,
  now: number,
): boolean {
  const expired = now > relay.deadline * 1000 + RELAY_EXPIRY_MARGIN_MS
  const overdue = relay.attempt === 0 && now - relay.requestedAt >= SWEEP_OVERDUE_MS
  return !ran(relay.requestId) && !expired && !overdue
}

/** Whether the wallet still waits for any of `relays` at `now`, in ms. */
export function anyRelayAwaited(
  relays: readonly BroadcastRelay[] | undefined,
  ran: (requestId: Hex) => boolean,
  now: number,
): boolean {
  return (relays ?? []).some((relay) => relayAwaited(relay, ran, now))
}

/**
 * What a token that an address holds needs at `now`, in ms: a request, as the one after `attempt`
 * unrun ones, or nothing while its request is awaited. `ran` says whether a request has a receipt
 * on L1: funds held after it ran arrived after it.
 */
export function relayNeed(
  relays: readonly BroadcastRelay[] | undefined,
  token: Address,
  ran: (requestId: Hex) => boolean,
  now: number,
): { attempt: number } | undefined {
  const relay = relays?.find((entry) => sameToken(entry.token, token))
  if (!relay || ran(relay.requestId)) return { attempt: 0 }
  return relayAwaited(relay, ran, now) ? undefined : { attempt: relay.attempt + 1 }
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
