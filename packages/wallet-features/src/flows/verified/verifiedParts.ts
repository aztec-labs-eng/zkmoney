import type { ErrorCode } from "@obsidion/core/errors"
import type { ReadonlyStore, VerifiedLine } from "@obsidion/front-core/headless"

/** What the phone has done with the request since it scanned the code. */
export type PhoneStage =
  /** It holds the request and waits for the user to approve it. */
  | "received"
  /** The user approved it, and the phone is proving. */
  | "proving"
  /** The phone sent its proofs. */
  | "proved"

/** Where the verify sheet is. `failed` holds the code, and the sheet's copy says it. */
export type VerifyStep =
  | { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "scan"; url: string }
  | { kind: "phone"; stage: PhoneStage }
  | { kind: "issuing"; operationId: string }
  | { kind: "done" }
  | { kind: "failed"; code: ErrorCode }

/** What the deposit screen shows for the verified rail. */
export type VerifiedReady =
  | { kind: "none" }
  | { kind: "authorizing" }
  | { kind: "publishing" }
  /** `deadline` is when the authorization ends, in unix seconds. */
  | { kind: "ready"; address: string; deadline: number }

/** An open zkPassport request: the phone scans `url`, then moves through its stages. */
export interface VerifyRequest<Proof> {
  url: string
  /** Undefined until the phone scans. */
  phone: ReadonlyStore<PhoneStage | undefined>
  /** Rejects when the user declines or the request fails. */
  proof: Promise<Proof>
}

/** What the verify flow takes from outside; it only passes the proof from one to the other. */
export interface VerifyPorts<Proof> {
  /** Aborting `signal` ends the request. */
  open(signal: AbortSignal): Promise<VerifyRequest<Proof>>
  /** Starts the `issue` Operation, which the flow follows in the session's Operations. */
  issue(proof: Proof, signal: AbortSignal): Promise<{ operationId: string }>
}

/** What the verify sheet reads and calls. */
export interface VerifyFlow {
  state: ReadonlyStore<VerifyStep>
  /** Opens the request once the sheet shows; the sheet going aborts `signal` and ends it. */
  start(signal: AbortSignal): void
  /** Opens a new request after a failure. */
  retry(): void
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    verifiedLine: ReadonlyStore<VerifiedLine | null>
  }
}
