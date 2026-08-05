import type {
  AssetKind,
  DepositAsset,
  EnvironmentEndpoints,
  EnvironmentId,
  ItemLifecycle,
  NoteBalanceAsset,
  PaylinkAsset,
  RecoverableAsset,
  WithdrawalAsset,
} from "../../domain"
import type { SubmissionWallet } from "../types"
import { BALANCES } from "./fixtures/balances"
import { DEPOSITS } from "./fixtures/deposits"
import { PAYLINKS } from "./fixtures/paylinks"
import { WITHDRAWALS } from "./fixtures/withdrawals"

type AssetPatch = Partial<
  Omit<DepositAsset, "kind"> &
    Omit<WithdrawalAsset, "kind"> &
    Omit<NoteBalanceAsset, "kind"> &
    Omit<PaylinkAsset, "kind">
>

/**
 * Single in-memory session state shared by every mock service, so a change made in one flow
 * (e.g. a withdrawal reaching Confirmed) is visible everywhere for the rest of the session.
 * Updates are immutable so React list state never aliases a mutated object.
 */
export class MockStore {
  deposits: DepositAsset[] = structuredClone(DEPOSITS)
  withdrawals: WithdrawalAsset[] = structuredClone(WITHDRAWALS)
  balances: NoteBalanceAsset[] = structuredClone(BALANCES)
  paylinks: PaylinkAsset[] = structuredClone(PAYLINKS)
  overrides: Partial<Record<EnvironmentId, Partial<EnvironmentEndpoints>>> = {}
  scanMeta: { completedAt: string; deep: boolean } | null = null
  submissionWallet: SubmissionWallet = {
    type: "bootstrap-eoa",
    address: "0x9f21c5a8d3b6e04f7a2c91d5b8e3f60a4c7d2b95",
  }

  allAssets(): RecoverableAsset[] {
    return [...this.deposits, ...this.withdrawals, ...this.balances, ...this.paylinks]
  }

  findAsset(kind: AssetKind, id: string): RecoverableAsset | undefined {
    return this.allAssets().find((a) => a.kind === kind && a.id === id)
  }

  patchAsset(kind: AssetKind, id: string, patch: AssetPatch): void {
    const apply = <T extends RecoverableAsset>(arr: T[]): T[] =>
      arr.map((a) => (a.id === id ? ({ ...a, ...patch } as T) : a))
    if (kind === "deposit") this.deposits = apply(this.deposits)
    else if (kind === "withdrawal") this.withdrawals = apply(this.withdrawals)
    else if (kind === "balance") this.balances = apply(this.balances)
    else this.paylinks = apply(this.paylinks)
  }

  setLifecycle(kind: AssetKind, id: string, lifecycle: ItemLifecycle): void {
    this.patchAsset(kind, id, { lifecycle })
  }

  upsertPaylink(paylink: PaylinkAsset): void {
    const rest = this.paylinks.filter((p) => p.id !== paylink.id)
    this.paylinks = [paylink, ...rest]
  }
}
