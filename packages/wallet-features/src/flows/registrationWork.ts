/**
 * A session's registration: the Tasks that watch, enter, recover and refund it, the executor that
 * sends its address's broadcast, and the parts its screens read. Each front's session builds it
 * over its own stores and page.
 */
import {
  chainFunding,
  chainPricing,
  fundingTransfers,
  healRegistrationDeposits,
  keyedService,
  memoryStore,
  registrationAsk,
  registrationCandidates,
  seedRegistrationCandidates,
  type AnchoredKey,
  type BroadcastExecutor,
  type BroadcastJobOf,
  type FundingPage,
  type OxideResumeDeps,
  type Page,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RegistrationAskFacts,
  type RegistrationRecovery,
  type Service,
  type Session,
  type Task,
  type TransferScanDeps,
  STAGE_NOTHING,
} from "@obsidion/front-core/headless"
import type { ContractService, ObsidionWallet } from "@obsidion/sdk"
import { signedWithoutSchedule } from "../registration/registrationAsk"
import {
  oweRegistrationBroadcast,
  registrationExecutor,
  registrationRebuildFront,
  type RegistrationBroadcastStores,
  type RegistrationPayloads,
  type RegistrationRebuildFront,
} from "./broadcasts/registrationExecutor"
import { claimPublishesAddress } from "./paylink/ticketContinuation"
import { owedRegistrationStore, type OwedRegistration } from "./registration/owedRegistration"
import { runDetectionTick } from "./registration/registrationDetection"
import { buildPageDetectionDeps } from "./registration/registrationFront"
import { registrationPricing, type RegistrationPricing } from "./registration/registrationPricing"
import { registrationRecovery, type RecoveryPage } from "./registration/registrationRecovery"
import {
  registrationDetection,
  registrationEntry,
  registrationHeal,
  registrationIdentity,
  registrationRederive,
  registrationRefunds,
  registrationSavedFunding,
} from "./registration/registrationTasks"

/** What a session's registration reads: its broadcasts' stores, the device's keys and the withdrawals. */
export type RegistrationSession = RegistrationBroadcastStores &
  Pick<Session, "withdrawals"> & {
    page: RegistrationBroadcastStores["page"] &
      RecoveryPage &
      FundingPage &
      Pick<Page, "config" | "platform" | "query" | "wallClock">
    auth: { getSecretKey(): Promise<AnchoredKey["msk"] | undefined> }
    device: ReadonlyStore<{ credentialId?: string | null }>
  }

export interface RegistrationPorts {
  wallet: TransferScanDeps["wallet"]
  contractService: Service<ContractService>
  /** The session holds an account, whose name's addresses the seeding Tasks derive. */
  hasAccount: boolean
  /** The device holds the session's key, so the name the registration enters is saved for it. */
  signedIn(): boolean
  /** Wakes the broadcasts Task, which sends what a registration owes. */
  wakeBroadcasts(): void
  /** The deposit rail's last pass, which an open ask follows. */
  railWatch?: ReadonlyStore<unknown>
}

/** The parts a session's registration builds, typed by their own types. */
export interface RegistrationParts extends RegistrationPricing {
  registrationFront: RegistrationRebuildFront
  oweRegistrationBroadcast: NonNullable<OxideResumeDeps["oweBroadcast"]>
  registrationPayloads: RegistrationPayloads
  confirmTag: (record: Pick<PendingRegistrationRecord, "sipaAddress">) => Promise<void>
  registrationRecovery: RegistrationRecovery
  registrationAsk: ReadonlyStore<RegistrationAskFacts | null>
  owedRegistration: ReadonlyStore<OwedRegistration | null>
  fundingTransfers: ReturnType<typeof fundingTransfers>
}

/** What a session's registration builds: its Tasks, the executor of its broadcast and its parts. */
export interface RegistrationWork {
  executor(wallet: ObsidionWallet): BroadcastExecutor<BroadcastJobOf<"registration">>
  tasks: Task[]
  named: Record<"registrationDetection" | "registrationIdentity" | "registrationRefunds", Task>
  parts: RegistrationParts
  close(): void
}

export function registrationWork(
  session: RegistrationSession,
  ports: RegistrationPorts,
): RegistrationWork {
  const { page, registrations, sipaDeposits, withdrawals, identity } = session
  const { askRules, admissionRules } = page.platform.registrationAsks
  const { wakeBroadcasts } = ports
  const front = registrationRebuildFront(page, session)
  const reads = keyedService("registrationReads", { retry: "manual" }, () =>
    buildPageDetectionDeps(page, session),
  )
  const detection = registrationDetection(registrations, reads, page.now, runDetectionTick)
  const entering = registrationIdentity(admissionRules, {
    registrations,
    sipaDeposits,
    identity,
    signedIn: ports.signedIn,
    save: (saved) => page.platform.session.saveIdentity(page, saved, STAGE_NOTHING),
    now: page.now,
  })
  const recovery = registrationRecovery(askRules, session)
  const refunds = registrationRefunds({ ...session, recovery })
  const savedFunding = registrationSavedFunding({
    registrations,
    sipaDeposits,
    l1Client: () => page.chain.l1Client(),
    now: page.now,
  })
  // A visitor's claim prices its link's split too.
  const pricing = registrationPricing(
    page.query,
    chainPricing(() => page),
    askRules,
  )
  /** The user keeps the tag: the write that confirms it owes the address's broadcast. */
  const confirmTag = async (record: Pick<PendingRegistrationRecord, "sipaAddress">) => {
    await registrations.confirmTag(record.sipaAddress)
    wakeBroadcasts()
  }
  const linkFunds = (record: Pick<PendingRegistrationRecord, "terms">) =>
    claimPublishesAddress(page.platform.storage.tabStash, record)
  const entry = registrationEntry(admissionRules, {
    ...pricing,
    registrations,
    sipaDeposits,
    withdrawals,
    registrationRecovery: recovery,
    linkFunds,
    confirmTag,
    now: page.now,
  })
  const seeding: Task[] = ports.hasAccount
    ? [
        registrationRederive({ wallet: ports.wallet }, session, (...args) =>
          registrationCandidates(...args).then((c) => seedRegistrationCandidates(c)),
        ),
        registrationHeal({ wallet: ports.wallet }, session, healRegistrationDeposits),
      ]
    : []
  return {
    executor: (wallet: ObsidionWallet) =>
      registrationExecutor(wallet, front, session, ports.contractService),
    tasks: [detection, entering, refunds, savedFunding, entry, ...seeding],
    named: {
      registrationDetection: detection,
      registrationIdentity: entering,
      registrationRefunds: refunds,
    },
    parts: {
      registrationFront: front,
      /**
       * Owing is a ledger write; the ledger proves it once the wallet is up. A ticket's claim on
       * this tab publishes the address itself, so it only keeps the fresh payload for that claim.
       */
      oweRegistrationBroadcast: (async (record, owed) => {
        if (!linkFunds(record))
          return oweRegistrationBroadcast(session, wakeBroadcasts, record, owed)
        if (owed?.payload)
          session.registrationPayloads.set(record.sipaAddress.toLowerCase(), owed.payload)
      }) satisfies NonNullable<OxideResumeDeps["oweBroadcast"]>,
      registrationPayloads: session.registrationPayloads,
      confirmTag,
      registrationRecovery: recovery,
      ...pricing,
      registrationAsk: registrationAsk({
        registrations,
        identity,
        sipaDeposits,
        wallClock: page.wallClock,
        registrationSchedule: pricing.registrationSchedule,
        readsSchedule: signedWithoutSchedule,
        railWatch: ports.railWatch ?? memoryStore(undefined).readonly,
      }),
      /** The open registration while it owes its deposit, at the **Page**'s wall clock. */
      owedRegistration: owedRegistrationStore({
        registrations,
        identity,
        sipaDeposits,
        withdrawals,
        registrationRecovery: recovery,
        page,
      }),
      /** Who funded each registration address, read while a view subscribes. */
      fundingTransfers: fundingTransfers(
        page.query,
        chainFunding(() => page),
        sipaDeposits,
      ),
    },
    close: () => reads.close(),
  }
}
