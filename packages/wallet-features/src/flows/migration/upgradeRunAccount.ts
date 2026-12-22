import {
  chainUpgradeRun,
  derived,
  type ChainReads,
  type PageChainConfig,
  type PageChainCore,
  type QueryState,
  type ReadonlyStore,
  type SavingsAccount,
  type UpgradePricing,
} from "@obsidion/front-core/headless"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { metadataRecordStates } from "./metadataRecord"

export const upgradeRunAccount = (
  config: Pick<PageChainConfig, "oxideProfile">,
  run: string,
): SavingsAccount =>
  run.split("/")[1] === config.oxideProfile.portal.toLowerCase() ? "main" : "savings"

const inferredRun = chainUpgradeRun("")

export const upgradeRunToken = (
  config: Pick<PageChainConfig, "oxideProfile">,
  run: string,
  tokens: { main?: string; savings?: string },
): string | undefined =>
  run.startsWith(inferredRun)
    ? run.slice(inferredRun.length)
    : tokens[upgradeRunAccount(config, run)]

const ready = <T>(state: QueryState<T>) => (state.status === "ready" ? state.value : undefined)

const answered = <T>(state: QueryState<T | null>): T | null | undefined =>
  state.status === "failed" ? null : ready(state)

export function upgradePricing({
  config,
  chain,
}: {
  config: Pick<PageChainConfig, "oxideProfile">
  chain: Pick<PageChainCore, "oxideTuple"> & Pick<ChainReads, "savingsPrice">
}): ReadonlyStore<UpgradePricing> {
  return derived([chain.oxideTuple, chain.savingsPrice] as const, (tuple, read) => {
    const pinned = ready(tuple)
    const savings = answered(read)
    const tokens = {
      main: pinned && bridgeUnderlying(pinned),
      savings: savings?.holding.held.underlying,
    }
    return {
      mainToken: tokens.main,
      savingsToken: tokens.savings,
      sharePrice: savings?.sharePrice,
      runToken: (run: string) => upgradeRunToken(config, run, tokens),
      settled: tuple.status !== "pending" && savings !== undefined,
    }
  })
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    upgradePricing: ReadonlyStore<UpgradePricing>
    metadataRecordState: ReturnType<typeof metadataRecordStates> | null
  }
}
