import type { ErrorCode } from "@obsidion/core/errors"
import type { Contact } from "@obsidion/front-core/headless"
import type { PayStage } from "./contactPay"

export interface ContactPayRouteState {
  request?: {
    id: string
    tag?: string
    amount: string
    source?: "link"
    requesterPin?: string
    note?: string
    link?: string
    standing?: boolean
  }
  from?: "detail"
  contact?: Contact
  saved?: boolean
}

export interface ContactPayRoute extends ContactPayRouteState {
  mode: "send" | "request"
  idOrTag: string
}

export type ContactPayPhase = "amount" | "confirm" | "working" | "sent"

export interface ContactPayState {
  entry: Contact | null | undefined
  lookupFailure?: ErrorCode
  upgrades: ReadonlyMap<string, boolean>
  phase: ContactPayPhase
  stage: PayStage
  failedOnce: boolean
  refused: boolean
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
  | { type: "cancelled" }
  | { type: "refused" }
  | { type: "failed" }
  | { type: "sent" }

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

export const contactPayTarget = (s: ContactPayState, route: ContactPayRoute) =>
  s.entry?.tag ?? (route.mode === "send" ? route.request?.tag : undefined)

export function contactPayUpgraded(
  s: ContactPayState,
  route: ContactPayRoute,
): boolean | undefined {
  const tag = contactPayTarget(s, route)
  return tag ? s.upgrades.get(tag) : true
}

export const contactPayNotFound = (s: ContactPayState, route: ContactPayRoute) =>
  s.entry === null && !route.request

export const contactPayChecking = (s: ContactPayState, route: ContactPayRoute) =>
  contactPayUpgraded(s, route) === undefined

export const contactPayBlocked = (s: ContactPayState, route: ContactPayRoute) =>
  contactPayNotFound(s, route) || !!s.lookupFailure || contactPayChecking(s, route) || s.refused

export const contactPaySavesPayee = (s: ContactPayState, route: ContactPayRoute) =>
  (route.contact ? !route.saved : !s.entry) || !!s.entry?.autoAdded
