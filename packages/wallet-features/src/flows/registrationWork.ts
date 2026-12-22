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
  hasAccount: boolean
  signedIn(): boolean
  wakeBroadcasts(): void
  railWatch?: ReadonlyStore<unknown>
}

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
  const pricing = registrationPricing(
    page.query,
    chainPricing(() => page),
    askRules,
  )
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
      owedRegistration: owedRegistrationStore({
        registrations,
        identity,
        sipaDeposits,
        withdrawals,
        registrationRecovery: recovery,
        page,
      }),
      fundingTransfers: fundingTransfers(
        page.query,
        chainFunding(() => page),
        sipaDeposits,
      ),
    },
    close: () => reads.close(),
  }
}
