import { bestEffort } from "@obsidion/core/errors"
import type { MigrationDirectDeposit, MigrationFundingBatch } from "@obsidion/core/types"
import type { IStorageAdapter } from "../storages/adapter"
import { depositAmounts } from "../services/deposits/depositAmounts"
import {
  directDepositKey,
  isSettledSipaPhase,
  type SipaDeposit,
} from "../../engine/deposits/sipaDeposits"

export interface UpgradeBatchItem {
  run: string
  id: string
  recipient: string
  direct?: MigrationDirectDeposit
  fromBlock?: string
  amount: string
  state: "planned" | "sent" | "refunded" | "received"
  approved: boolean
  tx?: string
  startTime: number
  inferred?: boolean
}

export function upgradeBatchArrived(arrival?: Pick<SipaDeposit, "phase">): boolean {
  return arrival?.phase === "claimed"
}

export function upgradeBatchFigure(
  batch: Pick<UpgradeBatchItem, "amount">,
  arrival?: SipaDeposit,
): bigint {
  if (upgradeBatchArrived(arrival) || arrival?.netAmount != null)
    return depositAmounts(arrival!).netAtomic
  return BigInt(batch.amount)
}

export function upgradeRunTotal(
  legs: readonly {
    batch: Pick<UpgradeBatchItem, "amount">
    arrival?: SipaDeposit
  }[],
): bigint {
  return legs.reduce(
    (sum, { batch, arrival }) =>
      arrival && isSettledSipaPhase(arrival.phase) && !upgradeBatchArrived(arrival)
        ? sum
        : sum + upgradeBatchFigure(batch, arrival),
    0n,
  )
}

const RUNS_KEY = "metadata-migration/runs"

export class UpgradeActivity {
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
  private static instances = new WeakMap<object, UpgradeActivity>()
  // eslint-disable-next-line local/listener-set -- ZKM-1625
  private listeners = new Set<() => void>()
  private cached: UpgradeBatchItem[] = []
  private cachedRecipients: ReadonlySet<string> = new Set()
  private loads = 0
  private read = false
  private registering: Promise<unknown> = Promise.resolve()

  // eslint-disable-next-line local/legacy-store -- ZKM-1625
  static get(storage: Pick<IStorageAdapter, "getItem" | "setItem">): UpgradeActivity {
    let activity = UpgradeActivity.instances.get(storage)
    if (!activity) UpgradeActivity.instances.set(storage, (activity = new UpgradeActivity(storage)))
    return activity
  }

  private constructor(private readonly storage: Pick<IStorageAdapter, "getItem" | "setItem">) {}

  async runs(storage = this.storage): Promise<string[]> {
    const raw = await storage.getItem(RUNS_KEY)
    return raw ? (JSON.parse(raw) as string[]) : []
  }

  async addRun(key: string, storage = this.storage): Promise<void> {
    await this.register(key, storage)
    await this.changed()
  }

  private register(key: string, storage: Pick<IStorageAdapter, "getItem" | "setItem">) {
    const register = this.registering.then(async () => {
      const runs = await this.runs(storage)
      if (!runs.includes(key)) await storage.setItem(RUNS_KEY, JSON.stringify([...runs, key]))
    })
    this.registering = Promise.allSettled([register])
    return register
  }

  reporting(
    key: string,
    storage: Pick<IStorageAdapter, "getItem" | "setItem">,
  ): Pick<IStorageAdapter, "getItem" | "setItem"> {
    return {
      getItem: (k) => storage.getItem(k),
      setItem: async (k, value) => {
        if (k === key) await this.register(key, storage)
        await storage.setItem(k, value)
        void bestEffort("storage.unavailable", this.changed())
      },
    }
  }

  items(): readonly UpgradeBatchItem[] {
    return this.cached
  }

  recipients(): ReadonlySet<string> {
    return this.cachedRecipients
  }

  loaded(): boolean {
    return this.read
  }

  async changed(): Promise<void> {
    const load = ++this.loads
    try {
      const { items, recipients } = await this.load()
      if (load === this.loads) {
        this.cached = items
        this.cachedRecipients = recipients
      }
    } finally {
      if (load === this.loads) {
        this.read = true
        this.listeners.forEach((listener) => listener())
      }
    }
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private async batch(
    run: string,
    id: string,
    recipients: Set<string>,
  ): Promise<MigrationFundingBatch | undefined> {
    const raw = await this.storage.getItem(`${run}/source/${id}`)
    const batch = raw ? (JSON.parse(raw) as MigrationFundingBatch) : undefined
    if (batch) recipients.add(batchRecipient(batch).toLowerCase())
    return batch?.sourceSelection ? batch : undefined
  }

  async directBatches(): Promise<UpgradeBatchItem[]> {
    const { items } = await this.load()
    return items.filter((item) => item.direct && item.state !== "planned")
  }

  private async load(): Promise<{ items: UpgradeBatchItem[]; recipients: Set<string> }> {
    const out: UpgradeBatchItem[] = []
    const recipients = new Set<string>()
    for (const run of await this.runs()) {
      for (let index = 0; ; index++) {
        const id = `remaining-${index}`
        const batch = await this.batch(run, id, recipients)
        if (!batch) break
        if (batch.abandoned) continue
        out.push({
          ...item(run, id, batch),
          state: batch.received
            ? "received"
            : batch.refunded
            ? "refunded"
            : batch.broadcastTx
            ? "sent"
            : "planned",
          approved: !!batch.approved,
          tx: batch.broadcastTx,
        })
      }
    }
    return { items: out, recipients }
  }
}

function batchRecipient(batch: MigrationFundingBatch): string {
  return batch.direct ? directDepositKey(batch.direct.recipientCommitment) : batch.recipient
}

function item(run: string, id: string, batch: MigrationFundingBatch) {
  return {
    run,
    id,
    recipient: batchRecipient(batch),
    ...(batch.direct ? { direct: batch.direct } : {}),
    fromBlock: batch.fromBlock,
    amount: batch.amount,
    startTime: batch.sentAt ?? batch.createdAt ?? 0,
  }
}
