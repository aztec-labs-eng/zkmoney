import type {
  DepositAsset,
  EnvironmentId,
  NoteBalanceAsset,
  PaylinkAsset,
  PaylinkStatus,
  WithdrawalAsset,
} from "../../domain"
import type {
  BalancesService,
  DepositsService,
  ManifestService,
  PaylinksService,
  WithdrawalsService,
} from "../types"
import { delay } from "./delay"
import type { MockStore } from "./store"

export class MockDepositsService implements DepositsService {
  constructor(private store: MockStore) {}

  async list(): Promise<DepositAsset[]> {
    await delay(400, 150)
    return [...this.store.deposits]
  }

  async get(id: string): Promise<DepositAsset | null> {
    await delay(150)
    return this.store.deposits.find((d) => d.id === id) ?? null
  }
}

export class MockWithdrawalsService implements WithdrawalsService {
  constructor(private store: MockStore) {}

  async list(): Promise<WithdrawalAsset[]> {
    await delay(400, 150)
    return [...this.store.withdrawals]
  }

  async get(id: string): Promise<WithdrawalAsset | null> {
    await delay(150)
    return this.store.withdrawals.find((w) => w.id === id) ?? null
  }
}

export class MockBalancesService implements BalancesService {
  constructor(private store: MockStore, private manifest: ManifestService) {}

  syncRequirements(envId: EnvironmentId): { needsSnapshot: boolean; estimate: string } {
    const env = this.manifest.environment(envId)
    if (!env) return { needsSnapshot: true, estimate: "unknown" }
    const needsSnapshot =
      env.lifecycle === "frozen" || env.lifecycle === "archived" || !env.endpoints.node
    return {
      needsSnapshot,
      estimate: needsSnapshot
        ? "~5 min first sync from the snapshot"
        : "~1 min sync from the live network",
    }
  }

  async list(): Promise<NoteBalanceAsset[]> {
    await delay(500, 200)
    return [...this.store.balances]
  }

  async get(id: string): Promise<NoteBalanceAsset | null> {
    await delay(150)
    return this.store.balances.find((b) => b.id === id) ?? null
  }
}

export class MockPaylinksService implements PaylinksService {
  constructor(private store: MockStore) {}

  async list(): Promise<PaylinkAsset[]> {
    await delay(400, 150)
    return [...this.store.paylinks]
  }

  async triage(fragment: string): Promise<PaylinkAsset> {
    await delay(450)
    const f = fragment.toLowerCase()
    const status: PaylinkStatus = f.includes("expired")
      ? "expired"
      : f.includes("unclaimed") || !f.includes("claimed")
      ? "unclaimed"
      : "claimed"
    const pasted: PaylinkAsset = {
      kind: "paylink",
      id: "pl-pasted",
      envId: "v5-portal2",
      tokenSymbol: "BOLD",
      amount: "42",
      lifecycle: status === "claimed" ? "confirmed" : "found",
      discoveredAt: new Date().toISOString().slice(0, 10),
      role: status === "expired" ? "creator" : "recipient",
      status,
      claimedAt: status === "claimed" ? "2026-07-14" : undefined,
    }
    this.store.upsertPaylink(pasted)
    return pasted
  }
}
