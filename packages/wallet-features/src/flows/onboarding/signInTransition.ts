import type { Hex } from "viem"
import type { RememberedAccount } from "@obsidion/front-core/headless"
import type { EnterResult } from "./oxideOnboarding"
import type { Found, KeyOption } from "./rowKeys"
import type { ByTagNotice } from "../../onboarding/steps/ConfirmTagModal/byTagNotice"
import type { Refusal } from "./signInSettle"

export type Unclaimed = Extract<EnterResult, { reason: "unclaimed" }>

export type EntryAction = "enter" | "enter:by-tag"

export type Reserved = {
  nameHashes: Hex[]
  ensDomain: string
  tag: string
  result: Unclaimed
  action: EntryAction
}

export type ConfirmError =
  | { kind: "notReserved"; tag: string }
  | { kind: "unmatched"; error: unknown }
  | { kind: "finishFailed" }

export type RowChoice = {
  account: RememberedAccount
  options: KeyOption[]
  reading?: boolean
  failed?: boolean
}

export interface SignInState {
  shown: boolean
  prepared: "pending" | "ready" | "failed"
  typed: string
  found?: Found
  notice?: ByTagNotice
  resolving: boolean
  slow: boolean
  row?: RowChoice
  refusal?: Refusal
  selectedTag: string
  confirming: boolean
  reserved?: Reserved
  confirmError?: ConfirmError
  prompted: boolean
  busy: boolean
  retired: RememberedAccount[]
}

export type SignInEvent =
  | { type: "shown" }
  | { type: "prepared"; prepared: SignInState["prepared"] }
  | { type: "typed"; typed: string }
  | { type: "resolving"; on: boolean }
  | { type: "slow" }
  | { type: "field"; found?: Found; notice?: ByTagNotice }
  | { type: "row"; row?: RowChoice }
  | { type: "running"; tag?: string }
  | { type: "prompted" }
  | { type: "refused"; refusal?: Refusal }
  | { type: "confirm"; reserved?: Reserved }
  | { type: "confirmed" }
  | { type: "confirmError"; error?: ConfirmError }
  | { type: "back"; tag: string }
  | { type: "busy"; on: boolean }
  | { type: "retired"; rows: RememberedAccount[] }

export function signInTransition(s: SignInState, e: SignInEvent): SignInState {
  switch (e.type) {
    case "shown":
      return { ...s, refusal: undefined, shown: true }
    case "prepared":
      return { ...s, prepared: e.prepared }
    case "typed":
      return {
        ...s,
        typed: e.typed,
        found: undefined,
        notice: undefined,
        resolving: false,
        slow: false,
      }
    case "resolving":
      return { ...s, resolving: e.on, slow: false }
    case "slow":
      return { ...s, slow: true }
    case "field":
      return { ...s, found: e.found, notice: e.notice, resolving: false, slow: false }
    case "row":
      return { ...s, row: e.row }
    case "running":
      return {
        ...s,
        refusal: undefined,
        shown: false,
        prompted: false,
        selectedTag: e.tag ?? s.selectedTag,
      }
    case "prompted":
      return { ...s, prompted: true }
    case "refused":
      return { ...s, refusal: e.refusal }
    case "confirm":
      return { ...s, confirming: true, reserved: e.reserved, confirmError: undefined }
    case "confirmed":
      return { ...s, confirming: false, reserved: undefined }
    case "confirmError":
      return { ...s, confirmError: e.error }
    case "back":
      return {
        ...s,
        confirming: false,
        reserved: undefined,
        confirmError: undefined,
        typed: "",
        found: undefined,
        notice: undefined,
        selectedTag: e.tag,
      }
    case "busy":
      return { ...s, busy: e.on }
    case "retired":
      return { ...s, retired: e.rows }
  }
}
