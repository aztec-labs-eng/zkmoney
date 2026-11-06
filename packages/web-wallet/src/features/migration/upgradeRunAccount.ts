import {
  chainUpgradeRun,
  derived,
  memoryStore,
  type ReadonlyStore,
  type Resource,
  type ResourceState,
  type SavingsPrice,
  type SavingsSource,
  type UpgradePricing,
} from "@obsidion/front-core"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { WebWalletConfig } from "../../config/env"
import type { PageFacts } from "../../session/pageChain"
import type { SavingsAccount } from "../savings/AccountSwitcher"

/** The account a run pays into: `webMetadataMigrationKey` saves its destination portal as its second segment. */
export const upgradeRunAccount = (config: WebWalletConfig, run: string): SavingsAccount =>
  run.split("/")[1] === config.oxideProfile.portal.toLowerCase() ? "main" : "savings"

const inferredRun = chainUpgradeRun("")

/** The token a run credits: an inferred run (`chainUpgradeRun`) names it, else its account's. */
export const upgradeRunToken = (
  config: WebWalletConfig,
  run: string,
  tokens: { main?: string; savings?: string },
): string | undefined =>
  run.startsWith(inferredRun)
    ? run.slice(inferredRun.length)
    : tokens[upgradeRunAccount(config, run)]

const NO_SAVINGS = memoryStore<ResourceState<null>>({ status: "ready", value: null }).readonly
const NO_PRICE = memoryStore<SavingsPrice | null | undefined>(null).readonly

const ready = <T>(state: ResourceState<T>) => (state.status === "ready" ? state.value : undefined)

/**
 * What values an upgrade run in dollars: the token Main's deposits settle in, the pinned bridge's
 * underlying, the Savings asset and the share price. It reads what others demanded and demands
 * nothing. The pinned tuple holds through a manifest refetch, so a value never drops out.
 */
export function upgradePricing(
  { config, chain }: PageFacts,
  savings: Resource<SavingsSource | null> | null,
  price: { price: ReadonlyStore<SavingsPrice | null | undefined> } | null,
): ReadonlyStore<UpgradePricing> {
  return derived(
    [chain.oxideTuple, savings ?? NO_SAVINGS, price?.price ?? NO_PRICE] as const,
    (tuple, source, read) => {
      const pinned = ready(tuple)
      const tokens = {
        main: pinned && bridgeUnderlying(pinned),
        savings: ready(source)?.assetAddress,
      }
      return {
        mainToken: tokens.main,
        savingsToken: tokens.savings,
        sharePrice: read?.sharePrice,
        runToken: (run: string) => upgradeRunToken(config, run, tokens),
        settled:
          tuple.status !== "pending" &&
          source.status !== "pending" &&
          (!ready(source) || read !== undefined),
      }
    },
  )
}
