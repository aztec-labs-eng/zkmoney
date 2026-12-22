import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { bestEffort } from "@obsidion/core/errors"
import {
  deploymentSpotHoldings,
  deploymentHoldings,
  type DeploymentHoldings,
  type Holding,
  type InvestPortal,
  type PinnedOxideDeployment,
  type SavingsPortal,
  type SipaIntentName,
  type SpotHolding,
} from "@obsidion/core/oxide"
import { readSipaPortalTerms, type ObsidionWallet, type SipaPortalTerms } from "@obsidion/sdk"
import type { Address, Chain, Hex, PublicClient, Transport } from "viem"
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

/**
 * How long a failed SIPA terms read waits before it reads again, while a deposit's reason is
 * shown.
 */
const TERMS_RETRY_MS = 15_000

/**
 * How a failed read of the investing assets backs off, so Total value and the Wallet and Investments
 * lists come back after an RPC blip. Five failed reads in a row, about 15 seconds, end the retries,
 * and the views show the failure with a way to read again.
 */
const SPOT_RETRY = { baseMs: 1_000, maxMs: 8_000, tries: 5 }

/** A holding's price, with the holding. */
export type SavingsPrice = HoldingPrice & { holding: Holding }

/** A holding's price read: its price, or `failed` when its read failed with no earlier one. */
export type SavingsPriceRead = SavingsPrice | { holding: Holding; failed: true }

/** An address's activity on the L1; each fact is undefined when its read did not answer. */
export interface L1AddressActivity {
  code?: boolean
  /** Whether that code is an EIP-7702 delegation: the address is a smart account, not a contract. */
  delegated?: boolean
  nonce?: number
  balance?: bigint
}

/** What the chain reads take from the profile: its Savings and Invest portals and listed holdings. */
export interface ChainReadsConfig {
  portals?:
    | { savings: readonly SavingsPortal[]; invest?: readonly InvestPortal[] | undefined }
    | undefined
  holdings?: readonly string[] | undefined
}

/** What the chain reads are built over. */
export interface ChainReadsDeps {
  query: QueryFactory
  client: () => PublicClient
  now: () => number
  bridgeChainClient: ChainReads["bridgeChainClient"]
  ensClient: ChainReads["ensClient"]
  /** The row token a recorded SIPA's funds settle on, for its terms. */
  recordedRowToken(
    deployment: PinnedOxideDeployment,
    intent: SipaIntentName,
    token: string | undefined,
  ): Promise<Address>
}

/** The page's reads over its deployment: SIPA terms, origin chains, holdings, scans and more. */
export interface ChainReads {
  /**
   * The terms of the row a recorded SIPA's funds settle on: the row of `token`, the token they are
   * in, or the intent's settlement row while none is recorded.
   */
  sipaPortalTerms(route: SipaRecordRoute, token: string | undefined): QueryEntry<SipaPortalTerms>
  /** The public client of a bridge chain the profile lists, one per chain; another throws. */
  bridgeChainClient(chainId: number): PublicClient<Transport, Chain>
  /** Reads on the bridge chains over {@link bridgeChainClient}. */
  originChain: OriginChain
  /** The pinned deployment's holdings. */
  holdings: QueryEntry<DeploymentHoldings>
  /** The pinned deployment's spot holdings, in the profile's order. */
  spotHoldings: QueryEntry<readonly SpotHolding[]>
  /** `spotHoldings`, each with its token's decimals and its portal's cap, read on Ethereum. */
  spotAssets: QueryEntry<readonly SpotAsset[]>
  /** A holding's share price and rate, read on L1. */
  holdingPrice(holding: Pick<Holding, "held">): QueryEntry<HoldingPrice>
  /**
   * The price of the first holding Savings prices, for a reader that takes one. Null where the
   * deployment has none.
   */
  savingsPrice: QueryEntry<SavingsPrice | null>
  /**
   * The price of each holding Savings can show, the profile's first, each read on its own: a
   * holding whose read fails keeps its earlier price, or reads `failed`, and the others keep
   * theirs.
   */
  savingsPrices: QueryEntry<readonly SavingsPriceRead[]>
  /**
   * The broadcaster artifact of the instance at `address`. `instance`: the broadcaster's on-chain
   * instance when the caller already read it.
   */
  broadcasterArtifact(
    wallet: ObsidionWallet,
    address: string | AztecAddress,
    instance?: { currentContractClassId: { toString(): string } },
  ): Promise<ContractArtifact>
  /** The L1's ENS client, or null when that chain has no ENS registry (a local chain). */
  ensClient(): EnsClient | null
  /** ENS primary names over {@link ensClient}, one entry per address. */
  ensName: EnsNames
  /** Each deployment's resolver-operator records, read past a saved cursor. */
  scans: DeploymentScans
  /** Each address's nonce, ETH balance and code on the L1, read again on every read. */
  l1AddressActivity(address: Address): QueryEntry<L1AddressActivity>
}

const settled = <T>(result: PromiseSettledResult<T>): T | undefined =>
  result.status === "fulfilled" ? result.value : undefined

/** The code of an EOA with an EIP-7702 delegation: this prefix, then its delegate's address. */
const DELEGATION = /^0xef0100[0-9a-f]{40}$/i

const isDelegation = (code: Hex | undefined): boolean => !!code && DELEGATION.test(code)

/** Each address's nonce, ETH balance and code on the L1, read again on every read. */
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
        delegated: code.status === "fulfilled" ? isDelegation(codeRead) : undefined,
        nonce: settled(nonce),
        balance: settled(balance),
      }
    },
    stale: 0,
  })
}

/**
 * The page's reads over the chain core's deployment, scans and broadcaster artifacts, and
 * `config`'s Savings. Each read is kept for the page unless its `stale` says otherwise, and its
 * next read reads a failed one again.
 */
export function createChainReads(
  config: ChainReadsConfig,
  deps: ChainReadsDeps,
  core: Pick<ChainFacts, "oxideDeployment" | "tokenMetadata" | "txAmountCap"> &
    Pick<ChainReads, "scans" | "broadcasterArtifact">,
): ChainReads {
  const { oxideDeployment: deployment } = core
  const { query, client, now } = deps
  const holdings = query<[], DeploymentHoldings>("holdings", {
    load: async (signal) =>
      deploymentHoldings((await deployment.read(signal)).deployment, config.portals?.savings),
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
