// Why a funded deposit still waits for its sweep: front-core's processing observer, over one read of
// each row's terms and the page's capacity stores, and the words the app shows for it. DEP.10.
import {
  createSipaProcessingObserver,
  processingCopy,
  recordedRowToken,
  settlementOf,
  SIPA_PROCESSING_COPY,
  sipaIntentName,
  type ChainFacts,
  type DepositTokens,
  type PortalCapacityRegistry,
  type QueryFactory,
  type ReadonlyStore,
  type RecordSet,
  type SipaDeposit,
  type SipaProcessingObserver,
  type SipaProcessingState,
  type SipaRecordRoute,
} from "@obsidion/front-core"
import { readSipaPortalTerms, type SipaPortalTerms } from "@obsidion/sdk"
import type { PublicClient } from "viem"
import type { DepositWaiting } from "../protocol"

/** A failed read of a row's terms is read again after this while a deposit's reason is followed, as on the web. */
const TERMS_RETRY_MS = 15_000

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export interface ProcessingDeps {
  query: QueryFactory
  /** The L1 client a row's terms are read through. */
  client: () => PublicClient
  chain: Pick<ChainFacts, "oxideDeployment">
  /** The chain whose SIPA swap rule applies. */
  swapChainId: bigint
  /** The page's one store per capacity bucket, which a coin's limits also read. */
  capacity: PortalCapacityRegistry
  /** The configured L1 chain: a deposit recorded on another has no portal here. */
  l1ChainId: number
  now: () => number
}

/**
 * An observer of why each of an account's deposits waiting for its sweep still waits. Every observer reads each
 * row's terms once, and each bucket's capacity through the page's one store for it.
 */
export function processingObservers(
  deps: ProcessingDeps,
): (deposits: ReadonlyStore<RecordSet<SipaDeposit>>) => SipaProcessingObserver {
  const terms = deps.query<[SipaRecordRoute, string | undefined], SipaPortalTerms>(
    "sipaPortalTerms",
    {
      load: async (route, token, signal) =>
        readSipaPortalTerms(deps.client(), {
          ...route,
          token: recordedRowToken(
            deps.swapChainId,
            await deps.chain.oxideDeployment.read(signal),
            sipaIntentName(route.intent),
            token,
          ),
        }),
      retry: { baseMs: TERMS_RETRY_MS, maxMs: TERMS_RETRY_MS },
    },
  )
  return (deposits) =>
    createSipaProcessingObserver({
      deposits,
      capacity: (key) => deps.capacity.store(key),
      terms,
      l1ChainId: deps.l1ChainId,
      now: deps.now,
    })
}

/** The token capacity is counted in: the row the funded coin settles on, the record's own until the coins are read. */
function settlementSymbol(record: SipaDeposit, coins: DepositTokens | undefined): string {
  const token = record.tokenAddress
  const funded = token && coins?.options.find((t) => same(t.address, token))
  return funded && coins ? settlementOf(coins, funded).symbol : record.tokenSymbol
}

/** Why `record` still waits, in front-core's words. */
export const depositWaiting = (
  record: SipaDeposit,
  state: SipaProcessingState,
  coins: DepositTokens | undefined,
): DepositWaiting => ({
  sipaAddress: record.sipaAddress,
  short: SIPA_PROCESSING_COPY[state.reason.kind].short,
  ...processingCopy(state, settlementSymbol(record, coins)),
})
