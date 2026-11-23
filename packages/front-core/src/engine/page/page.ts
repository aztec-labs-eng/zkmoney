/**
 * The Page's engine: what a front builds once, from its platform and the resolved config. Every
 * session it opens shares it. It reaches the host only through `WalletPlatform`.
 */
import type { Pace } from "@obsidion/core/cadence"
import type { PasskeyTypes, SignInRoute } from "@obsidion/core/types"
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
import { openDatabase, type Database, type DatabaseBackend, type Write } from "../store/database"
import { memoryStore, type ReadonlyStore, type Store } from "../store/store"
import { createTurn, type Turn } from "../store/turns"
import type { Namespace } from "../session/session"
import type { PrimedReads } from "../../oxide/chainFacts"
import { pageSponsors, type PageSponsors } from "../sponsorship/sponsorAccounts"
import {
  l1PublicClient,
  openPageChain,
  type PageChainConfig,
  type PageChainCore,
} from "./pageChain"

/**
 * The front's passkey policy, which a ceremony gate asks before it holds a sheet. `P` names the
 * policy's own terms, which the engine passes through without reading them.
 */
export interface PasskeyPolicy<P extends PasskeyTypes = PasskeyTypes> {
  /** What a sign-in, a phone, or a failed probe says: no phone reach known, and no laptop creation. */
  unprobed: { reach: P["reach"]; creation: P["creation"] }
  /** Whether a laptop may start a creation, with what the browser said about reaching a phone. */
  mayStartLaptopCeremony(reach: P["reach"]): boolean
  /** The refusal of a creation on a laptop that cannot reach a phone. */
  phoneUnreachable(): Error
  /** The route a creation's pick asks for. */
  routeForChoice(choice: P["choice"]): SignInRoute
  /** The creation sheet's options for what the probes said, with the page's own reads taken now. */
  sheetOptions(input: {
    reach: P["reach"]
    creation: P["creation"]
    preferred?: P["choice"]
    refusals: number
  }): {
    options: readonly { id: P["choice"]; supported: readonly string[] }[]
    selected: P["choice"]
  }
}

/** The front's session holder, and its storage of the session a sign-out ends. */
export interface SessionHolder {
  /** The namespace the device's pointers name: where the session's identity is saved. */
  activeNamespace(device: ReadonlyStore<unknown>): Namespace
  /** Stops the open session's tasks. */
  stopSession(): void
  /** Removes the session from every other rollup's database, and any copy an older build left. */
  clearSessionEverywhere(rollupVersion: string): Promise<void>
  /** Stages the device's session as signed out: the cached key alone when the pointers stay. */
  stageSignedOutKeys(w: Write, keepPointers: boolean): void
}

/** Where the front goes when the wallet leaves the page. */
export interface Navigation {
  /** Leaves for sign-in with a full reload. */
  leavePage(): Promise<void>
}

/** This tab's stash, which outlives its reload; it throws where the tab has no storage. */
export interface TabStash {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
}

/** How the front shows a failure, and the errors its screens tell apart. */
export interface PlatformErrors {
  /** Reports a logout that failed; `retry` runs the failed step again. */
  logoutFailed(error: unknown, retry?: () => void): void
  /** The session changed while the work ran: a commit, a sign-out, or another tab's. */
  sessionChanged(): Error
  /** The asserted passkey derives a different account than the one the claim was started with. */
  passkeyMismatch(): Error
}

/** What the front reports of the wallet's work. */
export interface PlatformTelemetry {
  /** Hears a key's commit: a backup passkey's sign-in reports that it succeeded. */
  keyCommitted(key: { credentialId: string; pubkey: string }): void
}

/** The origins a shared link opens on. */
export interface LinkOrigins {
  /** The page's origin: a full link opens on it, and so does a short one the apex doesn't route. */
  origin: string
  /** Whether the zk.money apex routes short links. */
  linkHost: boolean
  /** The origin a request link opens on, while the apex doesn't route short links. */
  requestOrigin(network: Network): string
}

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
  passkey: PasskeyPolicy
  session: SessionHolder
  navigation: Navigation
  storage: { tabStash: TabStash }
  errors: PlatformErrors
  telemetry: PlatformTelemetry
  links: LinkOrigins
}

/** The resolved config the page's engine reads. */
export interface PageConfig extends PageChainConfig {
  /** What the page's contract service is built from. */
  contractServiceOptions: ContractServiceOptions
}

/** The engine's page: every session it opens shares it. */
export interface Page extends PageWallet {
  /** The host the page was built on: the capabilities that differ between fronts. */
  platform: WalletPlatform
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
  /** The resolved config the page was opened over. */
  config: PageChainConfig
  /** The page's chain core: its manifest facts, L1 clients, node generations and oxide env. */
  chain: PageChainCore
  /** Who pays each sponsored batch, over the auth service of the session it runs in. */
  sponsors: PageSponsors
}

/**
 * The page over `platform` and `config`. `primed`: the demo's fixtures, read in place of the
 * manifest.
 */
export function openPage(platform: WalletPlatform, config: PageConfig, primed?: PrimedReads): Page {
  const { pace, visible, now } = platform
  const database = openDatabase(platform.databaseBackend)
  const query = queries({ pace, visible, now })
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
    platform,
    database,
    visible,
    pace,
    query,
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
    config,
    chain: openPageChain(
      config,
      { query, database, client: () => l1PublicClient(config) },
      config.contractServiceOptions.resolveClassArtifact,
      primed,
    ),
    sponsors: pageSponsors(platform.errors),
  }
}
