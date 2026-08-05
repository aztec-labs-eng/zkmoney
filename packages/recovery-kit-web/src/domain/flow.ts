import type { AssetKind } from "./assets"
import type { EnvironmentId } from "./environment"

export interface RecoveryAction {
  assetKind: AssetKind
  assetId: string
  /** Chosen exit for assets with several (deposit exit method, paylink claim/refund). */
  exit?: string
}

export type SubmissionMode = "self" | "relayer"

/** Everything the 4-step flow template renders; produced by SubmissionService.prepare. */
export interface FlowPlan {
  action: RecoveryAction
  envId: EnvironmentId
  title: string
  needs: string[]
  happens: string[]
  duration: string
  cost: { self: string; relayer?: string }
  worstCase: string
  /** Review-step rows. */
  details: { label: string; value: string }[]
  /** Whether the review step offers the self-vs-relayer choice. */
  submissionChoice: boolean
}
