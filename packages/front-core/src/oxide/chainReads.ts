import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { bestEffort } from "@obsidion/core/errors"
import {
  deploymentSpotHoldings,
  pinnedHoldings,
  type DeploymentHoldings,
  type Holding,
  type InvestPortal,
  type PinnedOxideDeployment,
  type SavingsPortal,
  type SipaIntentName,
  type SpotHolding,
} from "@obsidion/core/oxide"
import { readSipaPortalTerms, type ObsidionWallet, type SipaPortalTerms } from "@obsidion/sdk"
import type { Address, Chain, PublicClient, Transport } from "viem"
import { rpcOriginChain } from "../core/services/crossChain/rpcOriginChain"
import { ensNames, type EnsClient, type EnsNames } from "../core/services/ens"
import {
  HOLDING_PRICE_EVERY_MS,
  holdingPrices,
  type HoldingPrice,
} from "../core/services/holdings/holdingFigures"
import type { OriginChain } from "../engine/deposits/bridgeInTracker"
import { savingsHolding, savingsHoldings } from "../engine/balances/holdings"
import type { SpotAsset } from "../engine/balances/investLine"
import type { QueryEntry, QueryFactory } from "../engine/runtime/query"
import type { ChainFacts } from "./chainFacts"
import type { DeploymentScans } from "./resolverOperatorRecords"
import { sipaIntentName, type SipaRecordRoute } from "./sipaRoute"

const TERMS_RETRY_MS = 15_000

const SPOT_RETRY = { baseMs: 1_000, maxMs: 8_000, tries: 5 }

export type SavingsPrice = HoldingPrice & { holding: Holding }

export type SavingsPriceRead = SavingsPrice | { holding: Holding; failed: true }

export interface L1AddressActivity {
  code?: boolean
  nonce?: number
  balance?: bigint
}

export interface ChainReadsConfig {
  portals?:
    | { savings: readonly SavingsPortal[]; invest?: readonly InvestPortal[] | undefined }
    | undefined
  holdings?: readonly string[] | undefined
}

export interface ChainReadsDeps {
  query: QueryFactory
  client: () => PublicClient
  now: () => number
  bridgeChainClient: ChainReads["bridgeChainClient"]
  ensClient: ChainReads["ensClient"]
  recordedRowToken(
    deployment: PinnedOxideDeployment,
    intent: SipaIntentName,
    token: string | undefined,
  ): Promise<Address>
}

export interface ChainReads {
  sipaPortalTerms(route: SipaRecordRoute, token: string | undefined): QueryEntry<SipaPortalTerms>
  bridgeChainClient(chainId: number): PublicClient<Transport, Chain>
  originChain: OriginChain
  holdings: QueryEntry<DeploymentHoldings>
  spotHoldings: QueryEntry<readonly SpotHolding[]>
  spotAssets: QueryEntry<readonly SpotAsset[]>
  holdingPrice(holding: Pick<Holding, "held">): QueryEntry<HoldingPrice>
  savingsPrice: QueryEntry<SavingsPrice | null>
  savingsPrices: QueryEntry<readonly SavingsPriceRead[]>
  broadcasterArtifact(
    wallet: ObsidionWallet,
    address: string | AztecAddress,
    instance?: { currentContractClassId: { toString(): string } },
  ): Promise<ContractArtifact>
  ensClient(): EnsClient | null
  ensName: EnsNames
  scans: DeploymentScans
  l1AddressActivity(address: Address): QueryEntry<L1AddressActivity>
}

const settled = <T>(result: PromiseSettledResult<T>): T | undefined =>
  result.status === "fulfilled" ? result.value : undefined

export function l1AddressActivities(
  query: QueryFactory,
  client: () => Pick<PublicClient, "getTransactionCount" | "getBalance" | "getCode">,
) {
  return query<[Address], L1AddressActivity>("l1AddressActivity", {
    load: async (address) => {
      const l1 = client()
      const [nonce, balance, code] = await Promise.allSettled([
        l1.getTransactionCount({ address }),
        l1.getBalance({ address }),
        l1.getCode({ address }),
      ])
      const codeRead = settled(code)
      return {
        code: code.status === "fulfilled" ? !!codeRead && codeRead !== "0x" : undefined,
        nonce: settled(nonce),
        balance: settled(balance),
      }
    },
    stale: 0,
  })
}

export function createChainReads(
  config: ChainReadsConfig,
  deps: ChainReadsDeps,
  core: Pick<ChainFacts, "oxideDeployment" | "tokenMetadata" | "txAmountCap"> &
    Pick<ChainReads, "scans" | "broadcasterArtifact">,
): ChainReads {
  const { oxideDeployment: deployment } = core
  const { query, client, now } = deps
  const holdings = query<[], DeploymentHoldings>("holdings", {
    load: async (signal) => pinnedHoldings(await deployment.read(signal), config.portals?.savings),
  })()
  const spotHoldings = query<[], readonly SpotHolding[]>("spotHoldings", {
    load: async (signal) => {
      const { deployment: read } = await deployment.read(signal)
      return deploymentSpotHoldings(read, config.portals?.invest, config.portals?.savings).holdings
    },
    retry: SPOT_RETRY,
  })()
  const spotAssets = query<[], readonly SpotAsset[]>("spotAssets", {
    load: async (signal) =>
      Promise.all(
        (await spotHoldings.read(signal)).map(async (holding) => {
          const [{ decimals }, txAmountCap] = await Promise.all([
            core.tokenMetadata(holding.held.underlying as Address).read(signal),
            core.txAmountCap(holding.held.portal as Address).read(signal),
          ])
          return { ...holding, decimals, txAmountCap }
        }),
      ),
    retry: SPOT_RETRY,
  })()
  const holdingPrice = holdingPrices(query, client, now)
  const savingsPrices = query<[], readonly SavingsPriceRead[]>("savingsPrices", {
    load: async (signal) => {
      const priced = savingsHoldings(await holdings.read(signal), config.holdings)
      return Promise.all(
        priced.map(async (holding): Promise<SavingsPriceRead> => {
          const entry = holdingPrice(holding)
          const read = await bestEffort("unknown", entry.read(signal))
          signal.throwIfAborted()
          const kept = entry.get()
          const price = read ?? (kept.status === "ready" ? kept.value : undefined)
          return price ? { ...price, holding } : { holding, failed: true }
        }),
      )
    },
    poll: HOLDING_PRICE_EVERY_MS,
  })()
  const portalTerms = query<[SipaRecordRoute, string | undefined], SipaPortalTerms>(
    "sipaPortalTerms",
    {
      load: async (route, token, signal) => {
        const pinned = await deployment.read(signal)
        return readSipaPortalTerms(client(), {
          forwardingTable: route.forwardingTable,
          rowKey: route.rowKey,
          token: await deps.recordedRowToken(pinned, sipaIntentName(route.intent), token),
        })
      },
      retry: { baseMs: TERMS_RETRY_MS, maxMs: TERMS_RETRY_MS },
    },
  )

  const reads: ChainReads = {
    sipaPortalTerms: (route, token) =>
      portalTerms(
        { forwardingTable: route.forwardingTable, intent: route.intent, rowKey: route.rowKey },
        token,
      ),
    bridgeChainClient: deps.bridgeChainClient,
    originChain: rpcOriginChain(deps.bridgeChainClient),
    holdings,
    spotHoldings,
    spotAssets,
    holdingPrice,
    savingsPrices,
    savingsPrice: query<[], SavingsPrice | null>("savingsPrice", {
      load: async (signal) => {
        const holding = savingsHolding(await holdings.read(signal), config.holdings)
        return holding ? { ...(await holdingPrice(holding).read(signal)), holding } : null
      },
      poll: HOLDING_PRICE_EVERY_MS,
    })(),
    broadcasterArtifact: core.broadcasterArtifact,
    ensClient: deps.ensClient,
    ensName: ensNames(query, () => reads.ensClient()),
    scans: core.scans,
    l1AddressActivity: l1AddressActivities(query, client),
  }
  return reads
}
