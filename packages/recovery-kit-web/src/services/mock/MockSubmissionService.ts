import type {
  FlowPlan,
  ItemLifecycle,
  RecoverableAsset,
  RecoveryAction,
  SubmissionMode,
} from "../../domain"
import type { ManifestService, SubmissionService } from "../types"
import { delay } from "./delay"
import { buildFlowPlan } from "./flowPlans"
import type { MockStore } from "./store"

interface TrackStage {
  afterMs: number
  lifecycle: ItemLifecycle
  note?: string
  patch?: Parameters<MockStore["patchAsset"]>[2]
}

export class MockSubmissionService implements SubmissionService {
  constructor(private store: MockStore, private manifest: ManifestService) {}

  async prepare(action: RecoveryAction): Promise<FlowPlan> {
    await delay(300)
    const asset = this.store.findAsset(action.assetKind, action.assetId)
    if (!asset) throw new Error(`Unknown ${action.assetKind} "${action.assetId}"`)
    const env = this.manifest.environment(asset.envId)
    if (!env) throw new Error(`Unknown environment "${asset.envId}"`)
    return buildFlowPlan(asset, env, action)
  }

  async authorize(action: RecoveryAction): Promise<void> {
    await delay(1000)
    this.store.setLifecycle(action.assetKind, action.assetId, "authorized")
  }

  async submit(action: RecoveryAction, _mode: SubmissionMode): Promise<{ txRef: string }> {
    await delay(600)
    return { txRef: mockTxRef(action) }
  }

  track(
    action: RecoveryAction,
    onUpdate: (state: ItemLifecycle, note?: string) => void,
  ): () => void {
    const asset = this.store.findAsset(action.assetKind, action.assetId)
    if (!asset) return () => {}
    const timers: ReturnType<typeof setTimeout>[] = []
    let at = 0
    for (const stage of buildTrackStages(asset, action)) {
      at += stage.afterMs
      timers.push(
        setTimeout(() => {
          if (stage.patch) this.store.patchAsset(action.assetKind, action.assetId, stage.patch)
          this.store.setLifecycle(action.assetKind, action.assetId, stage.lifecycle)
          onUpdate(stage.lifecycle, stage.note)
        }, at),
      )
    }
    return () => timers.forEach(clearTimeout)
  }
}

function buildTrackStages(asset: RecoverableAsset, action: RecoveryAction): TrackStage[] {
  if (asset.kind === "deposit" && (action.exit ?? asset.exits[0]?.method) === "refund-bundle") {
    return [
      { afterMs: 700, lifecycle: "authorized", note: "Building the refund proof in your browser…" },
      { afterMs: 1600, lifecycle: "authorized", note: "Collecting the TEE co-signature…" },
      { afterMs: 1200, lifecycle: "submitted", note: "Refund bundle submitted to L1" },
      { afterMs: 1800, lifecycle: "confirmed", note: "Refund confirmed on L1" },
    ]
  }
  if (asset.kind === "balance" && asset.noteStatus === "frozen") {
    const total = asset.batchesTotal ?? 1
    const stages: TrackStage[] = []
    for (let k = (asset.batchesRefunded ?? 0) + 1; k <= total; k++) {
      stages.push({
        afterMs: 1200,
        lifecycle: "submitted",
        note: `Refunding batch ${k} of ${total}…`,
        patch: { batchesRefunded: k },
      })
    }
    stages.push({
      afterMs: 1400,
      lifecycle: "confirmed",
      note: "All batches refunded",
      patch: { noteStatus: "refunded" },
    })
    return stages
  }
  return [
    { afterMs: 900, lifecycle: "submitted", note: "Submitted to L1" },
    { afterMs: 2200, lifecycle: "confirmed", note: "Confirmed" },
  ]
}

function mockTxRef(action: RecoveryAction): string {
  const seed = `${action.assetKind}:${action.assetId}:${action.exit ?? ""}`
  let h = 0
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return `0x${h.toString(16).padStart(8, "0")}${"c4a91d5b8e3f60a2".repeat(4).slice(0, 56)}`
}
