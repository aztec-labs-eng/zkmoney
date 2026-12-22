import type { IStorageAdapter, StorageLock } from "../storages/adapter"
import {
  advanceMetadataMigration,
  newMetadataMigration,
  parseMetadataMigrationRecord,
  type MetadataMigrationRecord,
  type MetadataMigrationSteps,
  type MetadataMigrationSummary,
} from "./metadataMigrationFlow"
import type { ApprovalGate } from "./savedApprovals"

export class MetadataMigrationController {
  private running?: Promise<MetadataMigrationRecord | null>
  private execution?: { id: string; plan?: string; draft?: string; signal?: AbortSignal }
  // eslint-disable-next-line local/listener-set -- ZKM-1625
  private listeners = new Set<() => void>()
  private record: MetadataMigrationRecord | null = null

  constructor(
    // eslint-disable-next-line local/legacy-store -- ZKM-1625
    private readonly storage: Pick<IStorageAdapter, "getItem" | "setItem">,
    private readonly steps: MetadataMigrationSteps,
    private readonly key: string,
    private readonly lock: StorageLock = (fn) => fn(),
    private readonly gate?: ApprovalGate,
  ) {}

  getSnapshot = () => this.record
  // eslint-disable-next-line local/listener-set -- ZKM-1625
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private publish(record: MetadataMigrationRecord | null) {
    this.record = record
    this.listeners.forEach((listener) => listener())
  }

  async load(): Promise<void> {
    const raw = await this.storage.getItem(this.key)
    this.publish(raw ? parseMetadataMigrationRecord(raw) : null)
  }

  advance(
    start = false,
    signal?: AbortSignal,
    {
      observeOnly = false,
      promptless = false,
      onPrepared,
      prepareOnly = false,
      approvalsOnly = false,
      prompts = start,
      summary,
      exclusive,
      beforeApproval,
    }: {
      observeOnly?: boolean
      promptless?: boolean
      onPrepared?: () => void
      prepareOnly?: boolean
      approvalsOnly?: boolean
      prompts?: boolean
      summary?: MetadataMigrationSummary
      exclusive?: <T>(step: (operationId?: string) => Promise<T>) => Promise<T>
      beforeApproval?: (approved: number, total: number) => Promise<void>
    } = {},
  ): Promise<MetadataMigrationRecord | null> {
    if (this.running) return this.running
    const run = this.lock(async () => {
      if (this.gate) {
        this.gate.signal = signal
        this.gate.prompts = prompts
        this.gate.approvalsOnly = approvalsOnly
      }
      const raw = await this.storage.getItem(this.key)
      const existing = raw ? parseMetadataMigrationRecord(raw) : null
      if (!existing && !start) return null
      const owned = this.execution
      const live =
        owned && owned.id === existing?.executionId && !owned.signal?.aborted ? owned : undefined
      const record = existing
        ? { ...existing, plan: live?.plan, draft: live?.draft }
        : newMetadataMigration(this.key, await this.steps.binding())
      const result = await advanceMetadataMigration(
        record,
        this.steps,
        async (next) => {
          const { plan, draft, ...checkpoint } = next
          const execution =
            plan || draft ? { id: crypto.randomUUID(), plan, draft, signal } : undefined
          await this.storage.setItem(
            this.key,
            JSON.stringify({ ...checkpoint, executionId: execution?.id }),
          )
          this.execution = execution
          this.publish(next)
        },
        {
          start,
          interrupted: !!existing && !live,
          signal,
          observeOnly,
          promptless,
          onPrepared,
          prepareOnly: prepareOnly || approvalsOnly,
          approvalsOnly,
          summary,
          exclusive,
          beforeApproval,
        },
      )
      this.publish(result)
      return result
    })
    this.running = run.finally(() => {
      this.running = undefined
      if (this.gate) {
        this.gate.signal = undefined
        this.gate.prompts = true
        this.gate.approvalsOnly = false
      }
    })
    return this.running
  }
}
