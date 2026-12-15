/** The contact pay screen's state: who it pays or asks, whether they can be paid, and its step. */
import type { ErrorCode } from "@obsidion/core/errors"
import type { Contact } from "@obsidion/front-core/headless"
import type { PayStage } from "./contactPay"

/**
 * Router state: a fulfilling send carries the request (activity-row Send, or a decoded request
 * link via its pay page); `from` marks entry from the contact detail, which stays as the backdrop
 * and is popped back to on success instead of pushed again. Link requests add: `source:"link"`
 * (no local row — the fulfilled signal must not require one), the packet's requester pin, and
 * the note.
 */
export interface ContactPayRouteState {
  request?: {
    id: string
    tag?: string
    /**
     * The amount in whole tokens as the link shows it; "" for any amount, which starts on the
     * amount phase.
     */
    amount: string
    source?: "link"
    requesterPin?: string
    note?: string
    /** The pay page's path and hash, so the payer can switch to its Ethereum route. */
    link?: string
    /** From a standing `/pay/<tag>` page rather than a minted request. */
    standing?: boolean
  }
  from?: "detail"
  /** The person the page already loaded, so the flow opens without looking them up again. */
  contact?: Contact
  saved?: boolean
}

/** What the screen opened on: its mode, the person its route names, and the router state. */
export interface ContactPayRoute extends ContactPayRouteState {
  mode: "send" | "request"
  idOrTag: string
}

export type ContactPayPhase = "amount" | "confirm" | "working" | "sent"

export interface ContactPayState {
  /** The person paid or asked: undefined while looked up, null when the route names nobody. */
  entry: Contact | null | undefined
  /** Why the person could not be looked up: the screen shows it in their place. */
  lookupFailure?: ErrorCode
  /** Whether each tag read has upgraded off a retired rollup. */
  upgrades: ReadonlyMap<string, boolean>
  phase: ContactPayPhase
  stage: PayStage
  /** A submit failed here: the next is a retry. */
  failedOnce: boolean
  /** Found at send time, from a fresh manifest the cached read may not agree with. */
  refused: boolean
  /** Where a submit that sent nothing returns: the step it was made from. */
  returnTo: "amount" | "confirm"
}

export type ContactPayEvent =
  | { type: "found"; entry: Contact | null }
  | { type: "lookupFailed"; code: ErrorCode }
  | { type: "upgrade"; tag: string; upgraded: boolean }
  | { type: "confirm" }
  | { type: "amount" }
  | { type: "working" }
  | { type: "staged"; stage: PayStage }
  /** The user cancelled before proving, or closed the passkey prompt. */
  | { type: "cancelled" }
  /** The send found the recipient still on a retired rollup: nothing was sent. */
  | { type: "refused" }
  | { type: "failed" }
  /** A request went out. */
  | { type: "sent" }

/** A request with an amount opens on confirm. */
export const contactPayStart = (route: ContactPayRoute): ContactPayState => ({
  entry: route.contact,
  upgrades: new Map(),
  phase: route.request && route.request.amount !== "" ? "confirm" : "amount",
  stage: "resolving",
  failedOnce: false,
  refused: false,
  returnTo: "confirm",
})

export function contactPayTransition(s: ContactPayState, e: ContactPayEvent): ContactPayState {
  switch (e.type) {
    case "found":
      return s.entry === undefined && !s.lookupFailure ? { ...s, entry: e.entry } : s
    case "lookupFailed":
      return s.entry === undefined && !s.lookupFailure ? { ...s, lookupFailure: e.code } : s
    case "upgrade":
      return { ...s, upgrades: new Map(s.upgrades).set(e.tag, e.upgraded) }
    case "confirm":
      return { ...s, phase: "confirm" }
    case "amount":
      return { ...s, phase: "amount" }
    case "working":
      return {
        ...s,
        phase: "working",
        stage: "resolving",
        returnTo: s.phase === "amount" ? "amount" : "confirm",
      }
    case "staged":
      return { ...s, stage: e.stage }
    case "cancelled":
      return { ...s, phase: s.returnTo }
    case "refused":
      return { ...s, refused: true, phase: s.returnTo }
    case "failed":
      return { ...s, failedOnce: true, phase: s.returnTo }
    case "sent":
      return { ...s, phase: "sent" }
  }
}

/** The tag the screen pays or asks: the person's, or for a fulfilling send the request's. */
export const contactPayTarget = (s: ContactPayState, route: ContactPayRoute) =>
  s.entry?.tag ?? (route.mode === "send" ? route.request?.tag : undefined)

/** Whether the target has upgraded: undefined while it reads, and true without a tag. */
export function contactPayUpgraded(
  s: ContactPayState,
  route: ContactPayRoute,
): boolean | undefined {
  const tag = contactPayTarget(s, route)
  return tag ? s.upgrades.get(tag) : true
}

/** Whether the route's person wasn't found. A request names who it pays, so nobody is no miss. */
export const contactPayNotFound = (s: ContactPayState, route: ContactPayRoute) =>
  s.entry === null && !route.request

/** Whether the target's upgrade is still being read. */
export const contactPayChecking = (s: ContactPayState, route: ContactPayRoute) =>
  contactPayUpgraded(s, route) === undefined

/**
 * Whether the form is blocked: nobody was found or the person couldn't be looked up, the target's
 * upgrade is still being read, or a send found the recipient on a retired rollup.
 */
export const contactPayBlocked = (s: ContactPayState, route: ContactPayRoute) =>
  contactPayNotFound(s, route) || !!s.lookupFailure || contactPayChecking(s, route) || s.refused

/**
 * Paying a request saves an unsaved payee; a sender the wallet added from a transfer is approved
 * by paying their request.
 */
export const contactPaySavesPayee = (s: ContactPayState, route: ContactPayRoute) =>
  (route.contact ? !route.saved : !s.entry) || !!s.entry?.autoAdded
