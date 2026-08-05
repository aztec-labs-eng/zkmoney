import type {
  EnvLifecycle,
  EnvScanSummary,
  EnvironmentId,
  ScanProgress,
  ScanResult,
} from "../../domain"
import type { ManifestService, ScanService } from "../types"
import { delay } from "./delay"
import type { MockStore } from "./store"

const RECOMMENDED_EXIT: Record<EnvLifecycle, string> = {
  current: "Claim forward or withdraw as normal",
  older: "Withdraw to L1, then re-deposit into the current network",
  frozen: "Refund flows anchored to the freeze checkpoint (pure L1)",
  archived: "Refund flows from the pinned snapshot",
}

export class MockScanService implements ScanService {
  constructor(private store: MockStore, private manifest: ManifestService) {}

  async scan(opts?: {
    deep?: boolean
    onProgress?: (p: ScanProgress) => void
  }): Promise<ScanResult> {
    const envs = this.manifest.environments()
    const totalSteps = envs.length * 2
    const stepMs = (opts?.deep ? 8000 : 2400) / totalSteps
    let step = 0
    for (const env of envs) {
      for (const phase of ["deriving", "querying"] as const) {
        opts?.onProgress?.({ envId: env.id, phase, fraction: step / totalSteps })
        await delay(stepMs)
        step++
      }
      opts?.onProgress?.({ envId: env.id, phase: "done", fraction: step / totalSteps })
    }
    this.store.scanMeta = { completedAt: new Date().toISOString(), deep: opts?.deep ?? false }
    return this.lastResult()!
  }

  lastResult(): ScanResult | null {
    if (!this.store.scanMeta) return null
    const summaries: EnvScanSummary[] = []
    const emptyEnvIds: EnvironmentId[] = []
    for (const env of this.manifest.environments()) {
      const items = this.store.allAssets().filter((a) => a.envId === env.id)
      if (items.length === 0) {
        emptyEnvIds.push(env.id)
        continue
      }
      const totalsByToken: Record<string, string> = {}
      for (const item of items) {
        const prev = Number(totalsByToken[item.tokenSymbol] ?? 0)
        totalsByToken[item.tokenSymbol] = String(prev + Number(item.amount))
      }
      summaries.push({
        envId: env.id,
        items,
        totalsByToken,
        recommendedExit: RECOMMENDED_EXIT[env.lifecycle],
      })
    }
    return { ...this.store.scanMeta, summaries, emptyEnvIds }
  }
}
