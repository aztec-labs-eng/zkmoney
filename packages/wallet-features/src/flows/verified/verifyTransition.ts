import type { ErrorCode } from "@obsidion/core/errors"
import type { PhoneStage } from "@obsidion/front-core/headless"
import type { VerifyStep } from "./verifiedParts"

export type VerifyEvent =
  | { type: "requested" }
  | { type: "opened"; url: string }
  | { type: "phone"; stage: PhoneStage }
  | { type: "issuing"; operationId: string }
  | { type: "settled" }
  | { type: "failed"; code: ErrorCode }

/** The verify sheet's step. An event that does not apply to the step leaves it. */
export function verifyTransition(s: VerifyStep, e: VerifyEvent): VerifyStep {
  switch (e.type) {
    case "requested":
      return s.kind === "idle" || s.kind === "failed" ? { kind: "requesting" } : s
    case "opened":
      return s.kind === "requesting" ? { kind: "scan", url: e.url } : s
    case "phone":
      return s.kind === "scan" || s.kind === "phone" ? { kind: "phone", stage: e.stage } : s
    case "issuing":
      return s.kind === "done" || s.kind === "failed"
        ? s
        : { kind: "issuing", operationId: e.operationId }
    case "settled":
      return s.kind === "issuing" ? { kind: "done" } : s
    case "failed":
      return s.kind === "done" ? s : { kind: "failed", code: e.code }
  }
}
