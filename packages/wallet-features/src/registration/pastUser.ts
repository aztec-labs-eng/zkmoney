import type { Hex } from "viem"
import type { ErrorCode } from "@obsidion/core/errors"
import type { Query, ReadonlyStore } from "@obsidion/front-core/headless"
import type { ObsidionAccount } from "@obsidion/sdk"
import type { PastUserProof } from "../flows/registration/pastUserClaim"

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

export type PastUserOutcome =
  | "passed"
  | "linked"
  | "claimed"
  | "none"
  | "not_found"
  | "blocked"
  | "unsigned"
  | "failed"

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

export type PastUserLinkStatus = Query<[fragment: string], { link: { status: string } }>

export interface PastUserVerified extends PastUserProof {
  account: Hex
  tag?: string
  spent?: boolean
  fragment?: string
}

export function pastUserPickFree(verified: PastUserVerified | undefined, name?: string): boolean {
  if (!verified) return false
  return !verified.spent || (name !== undefined && name === verified.tag)
}

export interface PastUser {
  state: ReadonlyStore<{
    check: (PastUserState & { owner?: string }) | undefined
    running: boolean
    open: boolean
    verified: PastUserVerified | undefined
  }>
  recall(owner: string | undefined): PastUserState
  current(owner: string | undefined, recalled?: PastUserState): PastUserState
  setOpen(open: boolean): void
  openFromUrl(url: URL): URL | undefined
  setVerified(verified: PastUserVerified | undefined): void
  check(
    account: Hex,
    obsidionAccount: ObsidionAccount | undefined,
    linkStatus: PastUserLinkStatus,
    registered?: boolean,
  ): Promise<void>
  reset(owner: string | undefined): void
  recheck(owner: string | undefined): void
  claimedAtGrant(): void
}

export type LookupState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "not-found" }
  | { kind: "found" }
  | { kind: "invalid" }
  | { kind: "error" }

export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
