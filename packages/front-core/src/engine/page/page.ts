/**
 * The Page's engine: what a front builds once, from its platform and the resolved config. Every
 * session it opens shares it. It reaches the host only through `WalletPlatform`.
 */
import type { Pace } from "@obsidion/core/cadence"
import type {
  ContractService,
  ContractServiceOptions,
  IContractServiceStorage,
  Network,
} from "@obsidion/sdk"
import {
  contractServiceFactory,
  manifestGate,
  openContractService,
} from "../runtime/contractService"
import { createProver, type Prover } from "../runtime/prover"
import { queries, type QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"
import { createPageWallet, type PageWallet } from "../runtime/wallet"
import { createClock } from "../store/clock"
import { openDatabase, type Database, type DatabaseBackend } from "../store/database"
import { memoryStore, type ReadonlyStore, type Store } from "../store/store"
import { createTurn, type Turn } from "../store/turns"

/** What a front gives the engine: each field is a capability of its host. */
export interface WalletPlatform {
  /** The wallet database's backend. */
  databaseBackend: DatabaseBackend
  /** Where the contract service keeps its artifact memo. */
  contractStorage: IContractServiceStorage
  /** Whether the wallet is shown: the page's polls pause while it is not. */
  visible: ReadonlyStore<boolean>
  /** Every poll on outside state waits on it; a test world wakes it. */
  pace: Pace
  /** Wall time, ms epoch. */
  now: () => number
  /** When the page started, ms epoch. */
  startedAt: number
}

/** The resolved config the page's engine reads. */
export interface PageConfig {
  network: Network
  /** What the page's contract service is built from. */
  contractServiceOptions: ContractServiceOptions
}

/** The engine's page: every session it opens shares it. */
export interface Page extends PageWallet {
  database: Database
  visible: ReadonlyStore<boolean>
  /** Every poll on outside state waits on it; a test world wakes it. */
  pace: Pace
  /** Every remote value of the page, read at its pace while the page is visible. */
  query: QueryFactory
  /** Wall time, ms epoch: every clock and task of the page reads it. */
  now: () => number
  /** Wall time each second, ticking while a countdown reads it. */
  seconds: ReadonlyStore<number>
  /** Wall time every 30 s, for selectors: request expiry, stuck clocks, elapsed waits. */
  wallClock: ReadonlyStore<number>
  /** Set by a page exit that writes its sign-out first: the gates hold until the page goes. */
  leaving: Store<boolean>
  /** When this page became the active one: the interrupted-operations sweep ends what started before. */
  activeSince: Store<number>
  /** The one prover every proof of the page goes through: user flows go before background proofs. */
  prover: Prover
  contractService: Service<ContractService>
  /** Fails on a mainnet manifest the contract service refused. */
  manifestGate: Service<true>
  /** Every registration session and tick of the page's sessions, one at a time. */
  registrationTurn: Turn
}

/** The page over `platform` and `config`. */
export function openPage(platform: WalletPlatform, config: PageConfig): Page {
  const { pace, visible, now } = platform
  const wallet = createPageWallet({
    contractService: contractServiceFactory({
      network: config.network,
      storage: platform.contractStorage,
      options: config.contractServiceOptions,
    }),
  })
  const contractService = openContractService({
    wallet: wallet.wallet,
    options: config.contractServiceOptions,
    // Every sponsored rail here pays through the ClaimFPC, which each registers itself.
    registerSponsorFpc: false,
  })
  return {
    database: openDatabase(platform.databaseBackend),
    visible,
    pace,
    query: queries({ pace, visible, now }),
    now,
    seconds: createClock(1000, now),
    wallClock: createClock(30_000, now),
    leaving: memoryStore(false),
    // The host sets it once the page is the active one; until then the page's start stands.
    activeSince: memoryStore(platform.startedAt),
    prover: createProver({ now }),
    ...wallet,
    contractService,
    manifestGate: manifestGate(contractService),
    registrationTurn: createTurn(),
  }
}
