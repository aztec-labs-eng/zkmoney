/** The connect landing's state: the sheet over the contacts directory, and whether an add runs. */
import type { ErrorCode } from "@obsidion/core/errors"
import type { Contact } from "@obsidion/front-core/headless"
import type { ConnectPreview, ConnectPreviewResult } from "./connectReceive"

export type ConnectSheet =
  | { kind: "loading" }
  | { kind: "confirm"; preview: ConnectPreview }
  | { kind: "self-scan" }
  | { kind: "conflict"; scanned: Contact; existing: Contact }
  | { kind: "error"; code: ErrorCode }

export interface ConnectReceiveState {
  sheet: ConnectSheet
  adding: boolean
}

export type ConnectReceiveEvent =
  | { type: "previewed"; result: ConnectPreviewResult }
  | { type: "adding" }
  | { type: "added" }
  /** Nothing was added: `existing`, a stored row under another tag, matched the scan. */
  | { type: "conflict"; existing: Contact }
  | { type: "failed"; code: ErrorCode }

export function connectReceiveTransition(
  s: ConnectReceiveState,
  e: ConnectReceiveEvent,
): ConnectReceiveState {
  switch (e.type) {
    case "previewed": {
      const { result } = e
      return {
        ...s,
        sheet: result.kind === "error" ? { kind: "error", code: result.code } : result,
      }
    }
    case "adding":
      return { ...s, adding: true }
    case "added":
      return { ...s, adding: false }
    case "conflict":
      return s.sheet.kind === "confirm"
        ? {
            adding: false,
            sheet: { kind: "conflict", scanned: s.sheet.preview.contact, existing: e.existing },
          }
        : { ...s, adding: false }
    case "failed":
      return { adding: false, sheet: { kind: "error", code: e.code } }
  }
}
