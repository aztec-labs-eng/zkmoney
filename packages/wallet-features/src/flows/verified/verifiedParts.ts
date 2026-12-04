import type { ErrorCode } from "@obsidion/core/errors"
import type {
  Operations,
  PhoneStage,
  ReadonlyStore,
  TabStash,
  VerifyRequest,
} from "@obsidion/front-core/headless"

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

/** What the verify flow takes from outside; it only passes the proof from one to the other. */
export interface VerifyPorts<Proof> {
  /** Opens a request, or the one `resume` names. Aborting `signal` stops listening to it. */
  open(resume: string | undefined, signal: AbortSignal): Promise<VerifyRequest<Proof>>
  /**
   * Runs `issue` as the Operation `operationId`, through the prover; rejects when it fails. The
   * Operation outlives the sheet, and the flow follows its record.
   */
  issue(proof: Proof, operationId: string): Promise<void>
  /** The session's Operations, where the flow finds an `issue` a reload left on chain. */
  operations: Pick<Operations, "view" | "live">
  /** Keeps the open request's `resume` across a reload. */
  stash: TabStash
}

/** What the verify sheet reads and calls. */
export interface VerifyFlow {
  state: ReadonlyStore<VerifyStep>
  /**
   * Opens the request once the sheet shows, or resumes the open one. The sheet going aborts
   * `signal`; the request stays open until the phone answers.
   */
  start(signal: AbortSignal): void
  /** Opens a new request after a failure. */
  retry(): void
}
