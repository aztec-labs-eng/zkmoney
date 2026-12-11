/**
 * The past-user check's steps and the one transition between them, the shape of the page's check,
 * and the old wallet's address as the past-user modal reads it.
 */
import type { Hex } from "viem"
import type { ErrorCode } from "@obsidion/core/errors"
import type { Query, ReadonlyStore } from "@obsidion/front-core/headless"
import type { ObsidionAccount } from "@obsidion/sdk"
import type { PastUserProof } from "../flows/registration/pastUserClaim"

/**
 * `not_found` and `claimed` end a check that cannot pass with this wallet, and `blocked` one whose
 * address the screening policy refuses. `linked` ends one that earned only a paylink: its signature
 * was spent before, or its account has a tag already.
 */
export type PastUserStep =
  | "connect"
  | "sign"
  | "check"
  | "confirmed"
  | "not_found"
  | "claimed"
  | "linked"
  | "blocked"

export interface PastUserState {
  step: PastUserStep
  account?: Hex
  error?: ErrorCode
}

/** How a check ended, as its `past_user_check` event reports it. */
export type PastUserOutcome =
  | "passed"
  | "linked"
  | "claimed"
  | "none"
  | "not_found"
  | "blocked"
  | "unsigned"
  | "failed"

/**
 * The outcome of a check that ended in `state`. `none`: a registered account's check that earned
 * nothing to show.
 */
export function pastUserOutcome(state: PastUserState): PastUserOutcome {
  if (state.error) return state.error === "pastUser.unsigned" ? "unsigned" : "failed"
  switch (state.step) {
    case "confirmed":
      return "passed"
    case "linked":
    case "claimed":
    case "not_found":
    case "blocked":
      return state.step
    default:
      return "none"
  }
}

export type PastUserEvent =
  | { type: "connected"; account: Hex }
  | { type: "signed" }
  | { type: "confirmed" }
  | { type: "failed"; error: ErrorCode }
  | { type: "ended"; step: "not_found" | "claimed" | "linked" | "blocked" }
  | { type: "reset" }

const FOLLOWS = { signed: ["sign", "check"], confirmed: ["check", "confirmed"] } as const

/** Each step moves only from the one before it; a connected wallet starts over at signing. */
export function pastUserReducer(state: PastUserState, event: PastUserEvent): PastUserState {
  switch (event.type) {
    case "connected":
      return { step: "sign", account: event.account }
    case "failed":
      return { ...state, error: event.error }
    case "ended":
      return { step: event.step, account: state.account }
    case "reset":
      return { step: "connect" }
    default: {
      const [from, to] = FOLLOWS[event.type]
      return state.step === from && !state.error ? { ...state, step: to } : state
    }
  }
}

/** The **Session**'s `linkStatus` Query, read only for whether a link can still be claimed. */
export type PastUserLinkStatus = Query<[fragment: string], { link: { status: string } }>

/**
 * A past user verified before any passkey: the old wallet and its owner-less proof, kept for the tab
 * until a sign-out. `tag` is the tag picked for it. `spent` with a `tag` says the claim's grant
 * spent the proof on that tag. `spent` with no `tag` says the proof was spent before the check, so
 * it earns only the paylink. `fragment` is the fragment of the paylink the check handed out, which
 * pays the signup's deposit.
 */
export interface PastUserVerified extends PastUserProof {
  account: Hex
  tag?: string
  spent?: boolean
  fragment?: string
}

/**
 * Whether a past user's pick of `name` is free, or without one whether a new pick is. Every pick
 * before the grant spends the proof is free, and after it only the tag it was spent on.
 */
export function pastUserPickFree(verified: PastUserVerified | undefined, name?: string): boolean {
  if (!verified) return false
  return !verified.spent || (name !== undefined && name === verified.tag)
}

/**
 * The page's past-user check: one at a time, so closing its modal leaves it running and its result
 * reopens the modal. A passed check is kept for the tab, per account; before one, the owner-less
 * proof waits for a tag.
 */
export interface PastUser {
  state: ReadonlyStore<{
    check: (PastUserState & { owner?: string }) | undefined
    running: boolean
    open: boolean
    verified: PastUserVerified | undefined
  }>
  /** `owner`'s check as the tab remembers it: only a passed one survives a reload. */
  recall(owner: string | undefined): PastUserState
  /** The check `owner` sees: the running one, else its own. */
  current(owner: string | undefined, recalled?: PastUserState): PastUserState
  setOpen(open: boolean): void
  /** Opens the check when `url` carries `?welcome-back`, and returns `url` without it; else undefined. */
  openFromUrl(url: URL): URL | undefined
  /**
   * `url` that opens the check again in another browser, when `verified` is this tab's pass: the
   * pass lives in this tab alone.
   */
  handOff(url: string, verified: PastUserVerified | undefined): string
  setVerified(verified: PastUserVerified | undefined): void
  /**
   * "Used zk.money before": the old wallet's address is screened, then the wallet signs and this
   * browser proves. A `registered` account has a tag already, so its check earns only the paylink:
   * without one the check closes and says nothing. `linkStatus` is the **Session**'s, so a paylink
   * already claimed is not offered.
   */
  check(
    account: Hex,
    obsidionAccount: ObsidionAccount | undefined,
    linkStatus: PastUserLinkStatus,
    registered?: boolean,
  ): Promise<void>
  /** Starts over unless a check is running or has passed. */
  reset(owner: string | undefined): void
  /** Opens a fresh check, forgetting `owner`'s pass, so the check reads the paylink again. */
  recheck(owner: string | undefined): void
  /**
   * A grant refused the owner-less proof as spent: the check ends on its paylink, or as claimed
   * without one.
   */
  claimedAtGrant(): void
}

export type LookupState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "not-found" }
  | { kind: "found" }
  /** Text that can no longer become an address. */
  | { kind: "invalid" }
  /** The lookup itself failed; editing or re-pasting the address retries. */
  | { kind: "error" }

export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
