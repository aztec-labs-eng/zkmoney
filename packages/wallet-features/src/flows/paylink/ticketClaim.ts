import {
  type BackupRotations,
  bestEffort,
  type Claims,
  type ClaimsState,
  latestChainSeconds,
  linkIdFor,
  loadRecords,
  type OperationRecord,
  peekClaimStash,
  type Service,
  type Session,
  task,
  type Task,
  TxInFlightError,
  userFlowActive,
  within,
} from "@obsidion/front-core/headless"
import { decodePaylinkInline } from "@obsidion/sdk"
import { retryableFailure } from "../../operations/operations"
import { CLAIM_IO, claimFailureReason, retryable, showClaimFailure } from "./claimFlow"
import { claimWaitSeconds, withExpiry } from "../../paylink/claimWindow"
import { seededLink, type StashPage } from "./linkStatus"
import { linkClaimed, type PaylinkSession, type SponsoredPaylinkDeps } from "./sponsoredPaylink"
import type { LinkPage, ReadyPaylinkDeps } from "./sponsoredPaylink"
import { ticketSignupContinuation, type TicketActivation } from "./ticketContinuation"
import type { PaymentLink } from "../../paylink/types"

const TICKET_CLAIM_MS = 5_000

export type AutoClaimHold = { claimableFrom: number } | "preparing"

export type TicketClaimGate =
  | { kind: "idle" }
  | { kind: "tap" }
  | { kind: "hold"; hold: AutoClaimHold }
  | { kind: "claim" }

export function ticketClaimGate(i: {
  activation: TicketActivation["state"] | undefined
  link: PaymentLink | null
  chainNow: number | undefined
  open: boolean
}): TicketClaimGate {
  if (i.activation !== "ready" || !i.link) return { kind: "idle" }
  const link = withExpiry(i.link, i.chainNow)
  if (link.flavor !== "direct" || link.status !== "unclaimed" || link.claimableFrom == null)
    return { kind: "tap" }
  const wait = claimWaitSeconds(link.claimableFrom, i.chainNow)
  if (wait === undefined) return { kind: "hold", hold: "preparing" }
  if (wait > 0) return { kind: "hold", hold: { claimableFrom: link.claimableFrom } }
  return i.open ? { kind: "claim" } : { kind: "hold", hold: "preparing" }
}

export type TicketClaimView =
  | { kind: "idle" }
  | { kind: "hold"; hold: AutoClaimHold }
  | { kind: "claiming" }
  | { kind: "tap" }

export function claimLinkId(fragment: string): string | null {
  try {
    return linkIdFor(decodePaylinkInline(fragment))
  } catch {
    return null
  }
}

export function claimRefused(records: readonly OperationRecord[], linkId: string | null): boolean {
  let last: OperationRecord | undefined
  for (const r of records)
    if (r.kind === "paylink-claim" && r.payload.linkId === linkId)
      if (!last || r.startedAt > last.startedAt) last = r
  if (last?.state !== "failed") return false
  return last.cause === "dropped" || (!!last.failure && !retryableFailure(last.failure.code))
}

export function ticketClaimView(
  gate: TicketClaimGate,
  claims: Pick<ClaimsState, "running" | "declined">,
  fragment: string,
  refused: boolean,
): TicketClaimView {
  if (claims.running.has(fragment)) return { kind: "claiming" }
  if (refused || claims.declined.has(fragment) || gate.kind === "tap") return { kind: "tap" }
  if (gate.kind === "hold") return gate
  return gate.kind === "claim" ? { kind: "claiming" } : { kind: "idle" }
}

export type TicketClaimNeeds = {
  [K in "wallet" | "account" | "tokenService" | "teeSigner" | "contractService"]: Service<
    ReadyPaylinkDeps[K]
  >
}

export const TICKET_CLAIM_IO = {
  chainSeconds: ((...a) => latestChainSeconds(...a)) as typeof latestChainSeconds,
  claim: (deps: SponsoredPaylinkDeps, fragment: string) =>
    CLAIM_IO.claim(deps, fragment, true, Promise.resolve(), true),
  claimed: ((...a) => linkClaimed(...a)) as typeof linkClaimed,
  showFailure: showClaimFailure,
}

export type TicketClaimIo = typeof TICKET_CLAIM_IO & {
  open(
    own: Pick<Session, "page" | "backupRotations" | "rotationMarks">,
    address: string,
  ): Promise<boolean>
}

export function linkOf(page: LinkPage & StashPage, fragment: string): PaymentLink | null {
  try {
    return seededLink(page, fragment)
  } catch {
    return null
  }
}

export function ticketClaim(
  needs: TicketClaimNeeds,
  own: PaylinkSession & {
    claims: Claims
    backupRotations: BackupRotations | null
    rotationMarks: Session["rotationMarks"]
  },
  io: TicketClaimIo,
): Task {
  const { claims } = own
  const prover = own.page.prover.state
  return task("ticketClaim", {
    needs,
    every: TICKET_CLAIM_MS,
    whenHidden: TICKET_CLAIM_MS,
    backoff: { baseMs: TICKET_CLAIM_MS, maxMs: 60_000 },
    async run({ signal, wallet, account, contractService }) {
      const fragment = peekClaimStash(own.page.platform.storage.tabStash)
      if (!fragment) return
      const linkId = claimLinkId(fragment)
      const ended = () => {
        const { running, declined } = claims.state.get()
        const refused = claimRefused(own.operations.view.get().records, linkId)
        return running.has(fragment) || declined.has(fragment) || refused
      }
      const loaded = Promise.all([
        own.withdrawals.ready,
        loadRecords(own.registrations.view),
        loadRecords(own.operations.view),
      ])
      await within(loaded, "ticket claim records", { signal })
      if (ended()) return
      if (!own.withdrawals.list.get().hydrated) return
      const address = account.getAddress().toString()
      const burns = () => own.withdrawals.list.get().records
      const signup = () =>
        ticketSignupContinuation(own, fragment, address, burns())?.activation.state
      const activation = signup()
      const link = linkOf(own.page, fragment)
      const ready = activation === "ready" && link !== null
      const chainNow = ready
        ? await bestEffort(
            "unknown",
            within(io.chainSeconds(wallet.node), "chain time", { signal }),
          )
        : undefined
      const open = ready && (await within(io.open(own, address), "claim verdict", { signal }))
      const gate = ticketClaimGate({ activation, link, chainNow, open })
      if (gate.kind !== "claim" || !link) return
      const deps = { rollupAddress: wallet.networkId, session: own }
      const read = { session: own, wallet, contractService, account }
      if (await within(io.claimed(read, fragment), "link claimed", { signal })) {
        claims.decline(fragment)
        return claims.request(fragment)
      }
      if (signal.aborted || ended() || signup() !== "ready" || userFlowActive(prover.get())) return
      claims.start(fragment)
      const claiming = io
        .claim(deps, fragment)
        .catch((e: unknown) => {
          if (e instanceof TxInFlightError) return
          if (retryable(e)) throw e
          const reason = claimFailureReason(e, own.page.platform)
          if (reason === undefined) claims.decline(fragment)
          else claims.failed(fragment, reason)
          claims.request(fragment)
          if (reason !== undefined) io.showFailure(e, own.page.platform)
          throw e
        })
        .finally(() => claims.end(fragment))
      await within(claiming, "ticket claim", { signal })
    },
  })
}
