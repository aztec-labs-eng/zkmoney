/**
 * The past-user check's steps and the one transition between them, the shape of the page's check,
 * and the old wallet's address as the past-user modal reads it.
 */
import type { Hex } from "viem"
import type { ErrorCode } from "@obsidion/core/errors"
import type { ReadonlyStore } from "@obsidion/front-core/headless"
import type { ObsidionAccount } from "@obsidion/sdk"
import type { PastUserProof } from "../flows/registration/pastUserClaim"

/** `not_found` and `claimed` end a check that cannot pass with this wallet. */
export type PastUserStep = "connect" | "sign" | "check" | "confirmed" | "not_found" | "claimed"

export interface PastUserState {
  step: PastUserStep
  account?: Hex
  error?: ErrorCode
}

export type PastUserEvent =
  | { type: "connected"; account: Hex }
  | { type: "signed" }
  | { type: "confirmed" }
  | { type: "failed"; error: ErrorCode }
  | { type: "ended"; step: "not_found" | "claimed" }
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

/**
 * A past user verified before any passkey: the old wallet and its owner-less proof, kept for the tab
 * until a sign-out. `tag` is the tag picked for it, which the claim's grant spends it on.
 */
export interface PastUserVerified extends PastUserProof {
  account: Hex
  tag?: string
}

/**
 * Whether a past user's pick of `name` is free, or without one whether a new pick is. The claim's
 * grant spends the proof on its tag, so once the tab holds that grant only that tag stays free.
 * A drawn tag's grant takes the same slot, so a past user who picked the drawn name itself reads as
 * spent: another pick after that is paid.
 */
export function pastUserPickFree(
  verified: PastUserVerified | undefined,
  grantHandle: string | undefined,
  name?: string,
): boolean {
  if (!verified) return false
  const spent = verified.tag !== undefined && grantHandle === verified.tag
  return !spent || name === verified.tag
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
  setVerified(verified: PastUserVerified | undefined): void
  /** "Used zk.money before": the old wallet signs, this browser proves. */
  check(account: Hex, obsidionAccount: ObsidionAccount | undefined): Promise<void>
  /** Starts over unless a check is running or has passed. */
  reset(owner: string | undefined): void
  /** A grant refused the owner-less proof as spent: the check ends as claimed and says so. */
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
