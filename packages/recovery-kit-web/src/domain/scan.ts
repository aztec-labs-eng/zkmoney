import type { RecoverableAsset } from "./assets"
import type { EnvironmentId } from "./environment"

export interface ScanProgress {
  envId: EnvironmentId
  phase: "deriving" | "querying" | "done"
  /** Overall scan completion, 0..1. */
  fraction: number
}

export interface EnvScanSummary {
  envId: EnvironmentId
  items: RecoverableAsset[]
  totalsByToken: Record<string, string>
  recommendedExit: string
}

export interface ScanResult {
  completedAt: string
  deep: boolean
  summaries: EnvScanSummary[]
  emptyEnvIds: EnvironmentId[]
}
