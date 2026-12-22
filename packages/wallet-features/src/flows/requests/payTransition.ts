import type { RequestInlinePacket } from "@obsidion/front-core/headless"
import type { AccountlessResolveResult } from "./accountlessRequest"
import type { PayStart } from "../../requests/payStart"

export type PaySheet = "fund" | "bridge" | "address"

export interface PayState {
  sheet?: PaySheet
  waiting?: "fund" | "bridge"
  sent: boolean
  unresolved: boolean
  opening?: PayStart
}

export type PayEvent =
  | { type: "open"; sheet: PaySheet }
  | { type: "closed"; ended?: boolean }
  | { type: "connecting"; sheet: "fund" | "bridge" }
  | { type: "connected"; wallet: boolean; over: boolean }
  | { type: "origin"; onL1: boolean }
  | { type: "sent" }
  | { type: "sendFailed" }
  | { type: "sendUnresolved" }
  | { type: "again" }
  | { type: "retry" }
  | { type: "ended" }

export const payStart = (start: PayStart | undefined): PayState => ({
  sheet: start?.bridge ? "bridge" : undefined,
  sent: false,
  unresolved: false,
  opening: start,
})

const keptOn = (sheet: PaySheet, onL1: boolean) => (sheet === "bridge" ? !onL1 : onL1)

export function payTransition(s: PayState, e: PayEvent): PayState {
  switch (e.type) {
    case "open":
      return { ...s, sheet: e.sheet, waiting: undefined }
    case "closed":
      return { ...s, sheet: undefined, opening: e.ended ? undefined : s.opening }
    case "connecting":
      return { ...s, waiting: e.sheet }
    case "connected":
      if (!s.waiting) return s
      return {
        ...s,
        waiting: undefined,
        sheet: e.wallet && !e.over ? s.waiting : s.sheet,
      }
    case "origin":
      return s.sheet && !keptOn(s.sheet, e.onL1) ? { ...s, sheet: undefined } : s
    case "sent":
      return { ...s, sent: true, sheet: s.sheet === "fund" ? undefined : s.sheet }
    case "sendFailed":
      return { ...s, sent: false, unresolved: true }
    case "sendUnresolved":
      return { ...s, unresolved: true, sheet: undefined }
    case "again":
      return { ...s, unresolved: false }
    case "retry":
      return { ...s, sheet: undefined, sent: false, unresolved: false, opening: undefined }
    case "ended":
      return { ...s, opening: undefined }
  }
}

export function payFixedAmounts(
  packet: Pick<RequestInlinePacket, "amountAtomic">,
  result: Pick<AccountlessResolveResult, "grossAtomic">,
): { send: bigint; bridge: bigint } | undefined {
  return packet.amountAtomic > 0n
    ? { send: packet.amountAtomic, bridge: result.grossAtomic }
    : undefined
}
