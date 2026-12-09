/**
 * Builds a registration's broadcast for the ledger, and for the ticket claim that sends it: the
 * session's own payload while its claim is live, else a rebuild once the wallet is unlocked.
 */
import {
  BROADCAST_WAIT_MS,
  broadcastDeferral,
  WalletError,
  isTerminalRegistrationPhase,
  rebuildRegistrationBroadcast,
  registrationAt,
  type AccountRecord,
  type BroadcastDeferral,
  type BroadcastExecutor,
  type BroadcastJobOf,
  type PendingRegistrationRecord,
  type KeyedSession,
  type RegistrationBroadcastPayload,
  type Service,
  createRegistrationBroadcaster,
  type SponsorParts,
  registrationBroadcastSeen,
  unlockedSessionKeys,
  knownRegistrations,
  type Page,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { deploymentUsesRelay } from "@obsidion/core/oxide"
import { retrySignDeps } from "../registration/retrySignDeps"
import type { ContractService, ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { rememberReissuedClaim } from "../registration/receivedClaims"
import type { DetectionDeps, DetectionStores } from "../registration/registrationDetection"
import { buildPageDetectionDeps } from "../registration/registrationFront"
import { registrationOffer, type AskRules } from "../../registration/registrationAsk"

/** When the sweep stops accepting the payload: its claim's deadline, or its signed terms' if sooner. */
export function payloadDeadlineMs(payload: RegistrationBroadcastPayload): number {
  const claim = payload.domainAuth.deadline
  const terms = payload.signedTerms.deadline
  return Number(terms > 0n && terms < claim ? terms : claim) * 1000
}

/** Payloads a session just signed, by lowercase address, so the first attempt needs no re-sign. */
export type RegistrationPayloads = Map<string, RegistrationBroadcastPayload>

/** What a session's registration broadcasts read: the payloads it signed, and its stores. */
export type RegistrationBroadcastStores = DetectionStores &
  SponsorParts &
  KeyedSession & {
    registrationPayloads: RegistrationPayloads
    accountRecord: Pick<AccountRecord, "get"> | null
    page: Pick<Page, "platform">
    device: ReadonlyStore<{ passkeyMap: string | null }>
  }

/** What a rebuild reads from the front: this build's registration asks, and its detection deps. */
export interface RegistrationRebuildFront {
  askRules: AskRules
  detectionDeps(): Promise<DetectionDeps>
}

/** This build's rebuild front: the page's registration asks, and its detection deps. */
export const registrationRebuildFront = (
  page: Pick<Page, "config" | "platform">,
  session: DetectionStores & { device: ReadonlyStore<{ credentialId?: string | null }> },
): RegistrationRebuildFront => ({
  askRules: page.platform.registrationAsks.askRules,
  detectionDeps: () => buildPageDetectionDeps(page, session),
})

/**
 * Owe a registration's broadcast. `payload` is the session's own, so the first attempt reuses it;
 * `now` drops a backoff, for the user's own retry.
 */
export async function oweRegistrationBroadcast(
  session: Pick<RegistrationBroadcastStores, "registrationPayloads" | "sipaDeposits">,
  wakeBroadcasts: () => void,
  record: Pick<PendingRegistrationRecord, "account" | "sipaAddress">,
  opts: { payload?: RegistrationBroadcastPayload; now?: boolean } = {},
): Promise<void> {
  const address = record.sipaAddress.toLowerCase()
  if (opts.payload) session.registrationPayloads.set(address, opts.payload)
  await session.sipaDeposits.oweBroadcast(address, {
    kind: "registration",
    source: { type: "registration", account: record.account },
  })
  if (opts.now) await session.sipaDeposits.apply(address, { type: "broadcastRetry" })
  wakeBroadcasts()
}

/** The broadcast for a record whose session payload is gone: re-derived and re-signed. */
async function rebuild(
  front: RegistrationRebuildFront,
  networkId: string,
  record: PendingRegistrationRecord,
  keys: NonNullable<Awaited<ReturnType<typeof unlockedSessionKeys>>>,
  session: RegistrationBroadcastStores,
): Promise<RegistrationBroadcastPayload | BroadcastDeferral> {
  const signDeps = await retrySignDeps(session, keys, networkId, record)
  const { accountService } = signDeps
  const deps = await front.detectionDeps()
  const result = await rebuildRegistrationBroadcast(deps, record, {
    ...signDeps,
    accountService: {
      // A re-issued claim carries a new hold, and the stored terms follow it.
      signDomain: async (...args: Parameters<typeof accountService.signDomain>) => {
        const claim = await accountService.signDomain(...args)
        rememberReissuedClaim(front.askRules, session.registrations, record, claim)
        return claim
      },
    },
  })
  if (result.kind === "payload") return result.payload
  if (result.kind === "wait") return broadcastDeferral(session.page.now() + result.ms)
  throw new WalletError("deposit.addressRetired", result.kind)
}

/**
 * What publishes a registration's address, and the unlocked account that sends it: the session's
 * own payload while its claim and terms hold, else one rebuilt and re-signed. A deferral while the
 * wallet is locked or the rebuild must wait; throws `deposit.addressRetired` when nothing is left
 * to publish.
 */
export async function registrationBroadcastPayload(
  wallet: ObsidionWallet,
  front: RegistrationRebuildFront,
  record: PendingRegistrationRecord,
  session: RegistrationBroadcastStores,
): Promise<
  { payload: RegistrationBroadcastPayload; account: ObsidionAccount } | BroadcastDeferral
> {
  if (isTerminalRegistrationPhase(record.phase))
    throw new WalletError("deposit.addressRetired", "registration ended")
  if (record.replaced?.broadcastSpent)
    throw new WalletError("deposit.addressRetired", "registration broadcast spent")
  const keys = await unlockedSessionKeys(session, wallet)
  const owned =
    keys?.account.getAddress().toString().toLowerCase() === record.l2Address.toLowerCase()
  if (!keys || !owned) return broadcastDeferral(session.page.now() + BROADCAST_WAIT_MS, "unlock")
  // A cached payload whose claim or signed terms have lapsed would be refused at the sweep.
  const cached = session.registrationPayloads.get(record.sipaAddress.toLowerCase())
  const fresh =
    cached && payloadDeadlineMs(cached) > session.page.now() + BROADCAST_WAIT_MS
      ? cached
      : undefined
  const payload = fresh ?? (await rebuild(front, wallet.networkId, record, keys, session))
  return "deferred" in payload ? payload : { payload, account: keys.account }
}

export function registrationExecutor(
  wallet: ObsidionWallet,
  front: RegistrationRebuildFront,
  session: RegistrationBroadcastStores,
  contractService: Service<ContractService>,
): BroadcastExecutor<BroadcastJobOf<"registration">> {
  const recordOf = (job: BroadcastJobOf<"registration">) =>
    registrationAt(knownRegistrations(session.registrations), job.address)

  return {
    // A relay runs the sweep at once, so the broadcast waits for the deposit it sweeps. Two never
    // wait: a payment link's claim funds the address in the tx that publishes it, and an address
    // held back until its broadcast lands (`selectRegistrationAddressWithheld`) is funded after it.
    waits: async (job) => {
      const record = recordOf(job)
      const unfunded =
        record &&
        !isTerminalRegistrationPhase(record.phase) &&
        record.fundedAt === undefined &&
        record.nonDiscoverable !== true &&
        record.backup?.nonDiscoverable !== true &&
        registrationOffer(record.terms).funding !== "paylink"
      return unfunded && deploymentUsesRelay(await session.page.chain.oxideTuple.read())
        ? broadcastDeferral(session.page.now() + BROADCAST_WAIT_MS, "funds")
        : undefined
    },
    landed: async (job) => {
      const record = recordOf(job)
      if (!record) return false
      return registrationBroadcastSeen(
        session.sipaDeposits,
        record,
        session.page,
        wallet,
        job.republishSince,
      )
    },
    send: async (job, attempt) => {
      const record = recordOf(job)
      // An address the registration moved off (a refund at the earned price) closed as replaced:
      // it is recovered, not swept.
      if (!record) throw new WalletError("deposit.addressRetired", "registration ended")
      const built = await registrationBroadcastPayload(wallet, front, record, session)
      if ("deferred" in built) return built
      const { payload, account } = built
      const broadcast = createRegistrationBroadcaster({
        wallet,
        account,

        contractService: await contractService.ready(),
        handle: record.tag,
        session,
      })
      const txHash = await broadcast(payload, attempt)
      session.registrationPayloads.delete(job.address)
      await session.registrations.broadcastSent(job.address)
      return txHash
    },
    // A broadcast found on chain, e.g. one an earlier page sent before it could stamp the record.
    onLanded: async (job) => {
      session.registrationPayloads.delete(job.address)
      if (recordOf(job)?.broadcast === false) await session.registrations.broadcastSent(job.address)
    },
  }
}
