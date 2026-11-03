import {
  bestEffort,
  loadRecords,
  task,
  TxInFlightError,
  within,
  type RegistrationStore,
  type Resource,
  type Task,
  type Withdrawals,
} from "@obsidion/front-core"
import { claimVerdictNow } from "../actionGate"
import {
  CLAIM_IO,
  claimFailureReason,
  retryable,
  showClaimFailure,
} from "./ClaimLinkSheet/claimFlow"
import { latestChainSeconds } from "./chainTime"
import { claimWaitSeconds, withExpiry } from "./claimWindow"
import type { AutoClaimHold, Claims } from "./claims"
import { peekClaimStash } from "./claimStash"
import type { EmailClaimOwner } from "./emailClaim"
import { seededLink } from "./linkStatus"
import type { SponsoredPaylinkDeps } from "./sponsoredPaylink"
import { ticketSignupContinuation, type TicketActivation } from "./ticketContinuation"
import type { PaymentLink } from "./types"

const TICKET_CLAIM_MS = 5_000

/** What Home's own claim of a ticket signup's link does on a pass. */
export type TicketClaimGate =
  | { kind: "idle" }
  /** Only the review's tap claims it: an email link's sign-in, or a link that closed. */
  | { kind: "tap" }
  | { kind: "hold"; hold: AutoClaimHold }
  | { kind: "claim" }

/** A ready signup's direct link claims once its window opens, so no try is spent on a revert. */
export function ticketClaimGate(i: {
  activation: TicketActivation["state"] | undefined
  link: PaymentLink | null
  chainNow: number | undefined
  open: boolean
}): TicketClaimGate {
  if (i.activation !== "ready" || !i.link) return { kind: "idle" }
  const link = withExpiry(i.link, i.chainNow)
  if (link.flavor !== "direct" || link.status !== "unclaimed") return { kind: "tap" }
  const wait = claimWaitSeconds(link.claimableFrom, i.chainNow)
  if (wait === undefined || link.claimableFrom == null) return { kind: "hold", hold: "preparing" }
  if (wait > 0) return { kind: "hold", hold: { claimableFrom: link.claimableFrom } }
  return i.open ? { kind: "claim" } : { kind: "hold", hold: "preparing" }
}

export type TicketClaimNeeds = {
  [K in Exclude<keyof SponsoredPaylinkDeps, "rollupAddress">]: Resource<SponsoredPaylinkDeps[K]>
}

/** What the task calls out to, bound late for the suites that mock these modules. */
export const TICKET_CLAIM_IO = {
  chainSeconds: ((...a) => latestChainSeconds(...a)) as typeof latestChainSeconds,
  /** No upgrade or balance move holds a claim. */
  open: async (address: string) => (await claimVerdictNow(address)) === "open",
  claim: (own: EmailClaimOwner, deps: SponsoredPaylinkDeps, fragment: string, link: PaymentLink) =>
    CLAIM_IO.claim(own, deps, fragment, link, () => undefined, true, Promise.resolve()),
  showFailure: showClaimFailure,
}

function linkOf(fragment: string): PaymentLink | null {
  try {
    return seededLink(fragment)
  } catch {
    return null
  }
}

/**
 * Home's own claim of the link that pays for this account's signup: the signup entered the wallet
 * as soon as its name was reserved, so the claim starts once the link's window opens and the bell
 * carries it. A failure a later try may get past backs off; any other ends the automatic claim on
 * this page, and the review, with why and its Claim, is the retry.
 */
export function ticketClaim(
  needs: TicketClaimNeeds,
  own: EmailClaimOwner & {
    claims: Claims
    withdrawals: Withdrawals
    registrations: Pick<RegistrationStore, "view">
  },
  io = TICKET_CLAIM_IO,
): Task {
  const { claims } = own
  return task("ticketClaim", {
    needs,
    every: TICKET_CLAIM_MS,
    // A claim in flight is the user's transaction: hiding the page never aborts it.
    whenHidden: TICKET_CLAIM_MS,
    backoff: { baseMs: TICKET_CLAIM_MS, maxMs: 60_000 },
    async run({ signal, wallet, account, tokenService, teeSigner, contractService }) {
      const fragment = peekClaimStash()
      if (!fragment) return
      const { running, autoEnded } = claims.state.get()
      if (running.has(fragment) || autoEnded.has(fragment)) return
      const loaded = Promise.all([own.withdrawals.ready, loadRecords(own.registrations.view)])
      await within(loaded, "ticket claim records", { signal })
      // Until the burns load, a signup's own burn is missing and its claim reads as still owed.
      if (!own.withdrawals.list.get().hydrated) return
      const address = account.getAddress().toString()
      const burns = () => own.withdrawals.list.get().records
      const signup = () => ticketSignupContinuation(fragment, address, burns())?.activation.state
      const activation = signup()
      const link = linkOf(fragment)
      const ready = activation === "ready" && link !== null
      const chainNow = ready
        ? await bestEffort(
            "unknown",
            within(io.chainSeconds(wallet.node), "chain time", { signal }),
          )
        : undefined
      const open = ready && (await within(io.open(address), "claim verdict", { signal }))
      const gate = ticketClaimGate({ activation, link, chainNow, open })
      if (gate.kind === "hold") return claims.hold(fragment, gate.hold)
      claims.hold(fragment, undefined)
      if (gate.kind === "tap") return claims.gaveUp(fragment)
      if (gate.kind === "idle" || !link) return
      // Read again after the waits: the run may have ended, or another surface claimed the link.
      if (signal.aborted || claims.state.get().running.has(fragment) || signup() !== "ready") return
      claims.startAuto(fragment)
      const rollupAddress = wallet.networkId
      const deps = { wallet, account, tokenService, teeSigner, contractService, rollupAddress }
      const claiming = io
        .claim(own, deps, fragment, link)
        .catch((e: unknown) => {
          // The claim reached the node, and the bell follows it.
          if (e instanceof TxInFlightError) return
          if (retryable(e)) throw e
          // The review, with its Claim, is the retry: Home is asked to show it, and the error sheet
          // opens over it.
          const reason = claimFailureReason(e)
          if (reason !== undefined) claims.failed(fragment, reason)
          claims.endAuto(fragment)
          claims.request(fragment)
          if (reason !== undefined) io.showFailure(e, reason)
          throw e
        })
        .finally(() => claims.end(fragment))
      await within(claiming, "ticket claim", { signal })
    },
  })
}
