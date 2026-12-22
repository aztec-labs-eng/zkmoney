import type { ExecutorHolding, MultiStepExecutor, TermsKind } from "@obsidion/core/oxide"
import { WalletError } from "@obsidion/core/errors"
import type { Step } from "@obsidion/l1-contracts/multi_step/index.js"
import type { PublicClient } from "viem"
import type { MoveDirection } from "./conversion.js"
import type { HoldingDeployment } from "./holdingDeployment.js"

export type TermsClient = Pick<PublicClient, "readContract">

export interface TermsReader {
  previewDeposit(assets: bigint): Promise<bigint>
  previewRedeem(shares: bigint): Promise<bigint>
  convertToAssets(shares: bigint): Promise<bigint>
}

export interface BoundTerms {
  reader: TermsReader
  steps(direction: MoveDirection, minOut: bigint): Step[]
}

export interface TermsAdapter {
  readonly kind: TermsKind
  bind(client: TermsClient, deployment: HoldingDeployment, executor: MultiStepExecutor): BoundTerms
}

export type TermsAdapters = Partial<Record<TermsKind, TermsAdapter>>

export const termsAdapters = (...adapters: TermsAdapter[]): TermsAdapters =>
  Object.fromEntries(adapters.map((adapter) => [adapter.kind, adapter]))

export function bindTerms(
  terms: TermsAdapters,
  client: TermsClient,
  holding: ExecutorHolding,
  deployment: HoldingDeployment,
): BoundTerms {
  const adapter = terms[holding.terms]
  if (!adapter) {
    throw new WalletError(
      "holding.unsupported",
      `${holding.id}: terms ${holding.terms} have no implementation`,
    )
  }
  return adapter.bind(client, deployment, holding.executor)
}
