import type { AztecNode } from "@aztec-labs/aztec.js/node"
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
import type {
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
  RegisteredTeeSigner,
  TokenService,
} from "@obsidion/sdk"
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

/**
 * The link funds a signup that is ready for its burn, and it is a direct link, so nothing needs the
 * user. It waits for the claim window to open, since a try must not be spent on a revert, then for
 * the claim verdict.
 */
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
  wallet: Resource<ObsidionWallet>
  account: Resource<ObsidionAccount>
  token: Resource<TokenService>
  teeSigner: Resource<RegisteredTeeSigner>
  contractService: Resource<ContractService>
}

export interface TicketClaimDeps {
  claims: Claims
  /** The link stashed on this tab. */
  stashed(): string | null
  /** Settles once the registrations and the withdrawals are read. */
  loaded(): Promise<unknown>
  activation(fragment: string, address: string): TicketActivation["state"] | undefined
  /** This tab's read of the link; null for one that does not decode. */
  link(fragment: string): PaymentLink | null
  chainSeconds(node: AztecNode): Promise<number>
  /** No upgrade or balance move holds a claim. */
  open(address: string): Promise<boolean>
  claim(deps: SponsoredPaylinkDeps, fragment: string, link: PaymentLink): Promise<unknown>
  showFailure(e: unknown, reason: string): void
}

/**
 * Home's own claim of the link that pays for this account's signup: the signup entered the wallet
 * as soon as its name was reserved, so the claim starts once the link's window opens and the bell
 * carries it. A failure a later try may get past backs off; any other ends the automatic claim on
 * this page, and the review, with why and its Claim, is the retry.
 */
export function ticketClaim(needs: TicketClaimNeeds, deps: TicketClaimDeps): Task {
  const { claims } = deps
  return task("ticketClaim", {
    needs,
    every: TICKET_CLAIM_MS,
    // A claim in flight is the user's transaction: hiding the page never aborts it.
    whenHidden: TICKET_CLAIM_MS,
    backoff: { baseMs: TICKET_CLAIM_MS, maxMs: 60_000 },
    async run({ signal, wallet, account, token, teeSigner, contractService }) {
      const fragment = deps.stashed()
      if (!fragment) return
      const { running, autoEnded } = claims.state.get()
      if (running.has(fragment) || autoEnded.has(fragment)) return
      await within(deps.loaded(), "ticket claim records", { signal })
      const address = account.getAddress().toString()
      const link = deps.link(fragment)
      const activation = deps.activation(fragment, address)
      const ready = activation === "ready" && link !== null
      const chainNow = ready
        ? await bestEffort(
            "unknown",
            within(deps.chainSeconds(wallet.node), "chain time", { signal }),
          )
        : undefined
      const open = ready && (await deps.open(address))
      const gate = ticketClaimGate({ activation, link, chainNow, open })
      if (gate.kind === "hold") return claims.hold(fragment, gate.hold)
      claims.hold(fragment, undefined)
      if (gate.kind === "tap") return claims.gaveUp(fragment)
      if (gate.kind === "idle" || !link) return
      const sponsored = {
        wallet,
        account,
        tokenService: token,
        teeSigner,
        contractService,
        rollupAddress: wallet.networkId,
      }
      // Read again after the waits: another surface may have started the claim, or the run ended.
      if (signal.aborted || claims.state.get().running.has(fragment)) return
      claims.startAuto(fragment)
      const claiming = deps
        .claim(sponsored, fragment, link)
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
          if (reason !== undefined) deps.showFailure(e, reason)
          throw e
        })
        .finally(() => claims.end(fragment))
      await within(claiming, "ticket claim", { signal })
    },
  })
}

/** The task over this page's stash, the session's records and the wallet's own claim. */
export function webTicketClaim(
  needs: TicketClaimNeeds,
  own: EmailClaimOwner & {
    claims: Claims
    withdrawals: Withdrawals
    registrations: Pick<RegistrationStore, "view">
  },
): Task {
  return ticketClaim(needs, {
    claims: own.claims,
    stashed: () => peekClaimStash(),
    loaded: () => Promise.all([own.withdrawals.ready, loadRecords(own.registrations.view)]),
    activation: (fragment, address) =>
      ticketSignupContinuation(fragment, address, own.withdrawals.list.get().records)?.activation
        .state,
    link(fragment) {
      try {
        return seededLink(fragment)
      } catch {
        return null
      }
    },
    chainSeconds: latestChainSeconds,
    open: async (address) => (await claimVerdictNow(address)) === "open",
    claim: (deps, fragment, link) =>
      CLAIM_IO.claim(own, deps, fragment, link, () => undefined, true, Promise.resolve()),
    showFailure: showClaimFailure,
  })
}
