import type { Hex } from "viem"
import type { ErrorCode } from "@obsidion/core/errors"
import type { FundStart } from "../../deposit/depositStart"
import type { L1TokenBalance } from "@obsidion/front-core/headless"
import type { DepositStage } from "../../deposit/depositStart"

export type FundPhase = "form" | "ready" | "switching" | "switched" | "depositing"

export type FundNote = { code: ErrorCode } | { switchFailed: true }

export interface FundState {
  phase: FundPhase
  stage?: DepositStage
  review: { fee?: string; changed: boolean }
  note?: FundNote
  shortfall?: { balance: L1TokenBalance; over?: L1TokenBalance }
  sendingFrom?: Hex | null
  submitUrl?: string
}

export type FundEvent =
  | { type: "review"; fee?: string }
  | { type: "back" }
  | { type: "typed" }
  | { type: "switching" }
  | { type: "switched" }
  | { type: "switchEnded"; stuck: boolean }
  | { type: "depositing"; from: Hex | null }
  | { type: "stage"; stage: DepositStage }
  | { type: "browser"; url: string }
  | { type: "cancelled" }
  | {
      type: "failed"
      at: "form" | "ready"
      note?: FundNote
      shortfall?: FundState["shortfall"]
      feeChanged?: boolean
    }

export function fundStart(start: FundStart | undefined, fee: string | undefined): FundState {
  return {
    phase: start?.phase ?? "form",
    stage: start?.stage,
    note: start?.note,
    review: {
      fee: start && start.phase !== "form" ? fee : undefined,
      changed: start?.feeChanged ?? false,
    },
  }
}

export function fundTransition(s: FundState, e: FundEvent): FundState {
  switch (e.type) {
    case "review":
      return { ...s, phase: "ready", review: { fee: e.fee, changed: false } }
    case "back":
      return s.phase === "ready" ? { ...s, phase: "form", review: { changed: false } } : s
    case "typed":
      return s.note ? { ...s, note: undefined } : s
    case "switching":
      return { ...s, phase: "switching", note: undefined }
    case "switched":
      return s.phase === "switching" ? { ...s, phase: "switched" } : s
    case "switchEnded":
      return { ...s, phase: "ready", ...(e.stuck && { note: { switchFailed: true } }) }
    case "depositing":
      return {
        ...s,
        phase: "depositing",
        stage: undefined,
        sendingFrom: e.from,
        submitUrl: undefined,
      }
    case "stage":
      return s.phase === "depositing" ? { ...s, stage: e.stage } : s
    case "browser":
      return { ...s, submitUrl: e.url }
    case "cancelled":
      return s.phase === "depositing" ? { ...s, phase: "ready", stage: undefined } : s
    case "failed":
      return {
        ...s,
        phase: e.at,
        ...(e.note && { note: e.note }),
        ...(e.shortfall && { shortfall: e.shortfall }),
        ...(e.feeChanged && { review: { ...s.review, changed: true } }),
      }
  }
}
