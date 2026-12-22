import type { TabStash } from "../page/page"

export const CLAIM_STASH_KEY = "obsidion.pending-claim"

export const TICKET_STASH_KEY = "obsidion.pending-claim.ticket"

const PAST_USER_STASH_KEY = "obsidion.pending-claim.past-user"

export const RECEIVE_TO_ACCOUNT = { receive: "account" } as const

export const receivesToAccount = (state: unknown): boolean =>
  (state as { receive?: unknown } | null)?.receive === RECEIVE_TO_ACCOUNT.receive

export interface TicketSignupStash {
  fragment: string
  threshold?: string
  schedule: { fee: string; minDeposit: string }
  paid?: true
  pastUser?: true
  feeWaived?: true
  amount?: string
  memo?: string
  senderTag?: string
  claimableFrom?: number
  claimableUntil?: number
  tokenAddress?: string
  txHash?: string
  proverTip?: string
  speed?: "standard" | "faster"
  withdrawalFee?: string
}

export function stashClaimLink(stash: TabStash, fragment: string): void {
  stash.set(CLAIM_STASH_KEY, fragment)
}

export function offerClaimLink(stash: TabStash, fragment: string, pastUser = false): boolean {
  const waiting = stash.get(CLAIM_STASH_KEY)
  if (waiting === null) stash.set(CLAIM_STASH_KEY, fragment)
  const offered = (waiting ?? fragment) === fragment
  if (offered && pastUser) stash.set(PAST_USER_STASH_KEY, fragment)
  return offered
}

export function stashPastUserLink(stash: TabStash, fragment: string): void {
  stash.set(CLAIM_STASH_KEY, fragment)
  stash.set(PAST_USER_STASH_KEY, fragment)
}

export function waitingPastUserLink(stash: TabStash): string | undefined {
  const fragment = stash.get(CLAIM_STASH_KEY)
  return fragment !== null && pastUserClaimLink(stash, fragment) ? fragment : undefined
}

export function pastUserClaimLink(stash: TabStash, fragment: string): boolean {
  return stash.get(PAST_USER_STASH_KEY) === fragment
}

export function peekClaimStash(stash: TabStash): string | null {
  return stash.get(CLAIM_STASH_KEY)
}

export function clearClaimStash(stash: TabStash, fragment: string): void {
  if (stash.get(CLAIM_STASH_KEY) !== fragment) return
  stash.remove(CLAIM_STASH_KEY)
  stash.remove(TICKET_STASH_KEY)
  stash.remove(PAST_USER_STASH_KEY)
}

export function stashTicketSignup(stash: TabStash, ticket: TicketSignupStash): void {
  stash.set(CLAIM_STASH_KEY, ticket.fragment)
  stash.set(TICKET_STASH_KEY, JSON.stringify(ticket))
}

export function peekTicketSignup(stash: TabStash): TicketSignupStash | null {
  const raw = stash.get(TICKET_STASH_KEY)
  if (raw === null) return null
  try {
    const ticket = JSON.parse(raw) as TicketSignupStash
    return ticket.fragment === stash.get(CLAIM_STASH_KEY) ? ticket : null
  } catch {
    return null
  }
}

export function updateTicketSignup(
  stash: TabStash,
  patch: Partial<Omit<TicketSignupStash, "fragment">>,
): void {
  const ticket = peekTicketSignup(stash)
  if (!ticket) return
  stash.set(TICKET_STASH_KEY, JSON.stringify({ ...ticket, ...patch }))
}

export function clearTicketSignup(stash: TabStash): void {
  stash.remove(TICKET_STASH_KEY)
}
