/**
 * A registration's broadcasts on the ledger: the first publishes the address and posts the recovery
 * entries, and a later one requests the sweep of what the address holds. It also builds the payload
 * for the ticket claim that sends the first one: the session's own while its claim is live, else a
 * rebuild once the wallet is unlocked. A retired address publishes nothing: its job runs only the
 * rebuild that renews it, and ends once funds reach it.
 */
import {
  BROADCAST_WAIT_MS,
  broadcastDeferral,
  WalletError,
  isTerminalRegistrationPhase,
  rebuildRegistrationBroadcast,
  registrationAt,
  registrationFundsCommitted,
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
  registrationPayloadDeadline,
  registrationSweepsOwed,
  unlockedSessionKeys,
  knownRegistrations,
  type Page,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { retrySignDeps } from "../registration/retrySignDeps"
import type { ContractService, ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { getAddress } from "viem"
import { savingReissuedClaims } from "../registration/receivedClaims"
import type { DetectionDeps, DetectionStores } from "../registration/registrationDetection"
import { buildPageDetectionDeps } from "../registration/registrationFront"
import type { AskRules } from "../../registration/registrationAsk"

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

type SessionKeys = NonNullable<Awaited<ReturnType<typeof unlockedSessionKeys>>>

/** The broadcast for a record whose session payload is gone: re-derived and re-signed. */
async function rebuild(
  front: RegistrationRebuildFront,
  networkId: string,
  record: PendingRegistrationRecord,
  keys: SessionKeys,
  session: RegistrationBroadcastStores,
): Promise<RegistrationBroadcastPayload | BroadcastDeferral> {
  const signDeps = await retrySignDeps(session, keys, networkId, record)
  const result = await rebuildRegistrationBroadcast(
    await front.detectionDeps(),
    record,
    savingReissuedClaims(front.askRules, session.registrations, record, signDeps),
  )
  if (result.kind === "payload") return result.payload
  if (result.kind === "wait") return broadcastDeferral(session.page.now() + result.ms)
  throw new WalletError("deposit.addressRetired", result.kind)
}

/**
 * The unlocked keys of the account `record` registers, or a deferral while the wallet is locked.
 * Throws `deposit.addressRetired` when nothing is left to publish.
 */
async function publisherKeys(
  wallet: ObsidionWallet,
  record: PendingRegistrationRecord,
  session: RegistrationBroadcastStores,
): Promise<SessionKeys | BroadcastDeferral> {
  if (isTerminalRegistrationPhase(record.phase))
    throw new WalletError("deposit.addressRetired", "registration ended")
  // A retired address is renewed first: the deployment it moves to has sponsored nothing.
  if (record.replaced?.broadcastSpent && record.retiredAt === undefined)
    throw new WalletError("deposit.addressRetired", "registration broadcast spent")
  const keys = await unlockedSessionKeys(session, wallet)
  const owned =
    keys?.account.getAddress().toString().toLowerCase() === record.l2Address.toLowerCase()
  if (!keys || !owned) return broadcastDeferral(session.page.now() + BROADCAST_WAIT_MS, "unlock")
  return keys
}

/**
 * The session's own payload while its claim and terms hold, else one rebuilt and re-signed, which the
 * session keeps: a broadcast that waits must not sign again each time it asks, because the claim
 * server limits that. A deferral while the rebuild must wait.
 */
async function livePayload(
  wallet: ObsidionWallet,
  front: RegistrationRebuildFront,
  record: PendingRegistrationRecord,
  keys: SessionKeys,
  session: RegistrationBroadcastStores,
): Promise<RegistrationBroadcastPayload | BroadcastDeferral> {
  const address = record.sipaAddress.toLowerCase()
  // A cached payload whose claim or signed terms have lapsed would be refused at the sweep, and a
  // retired address has none worth sending: only its rebuild tells what becomes of it.
  const cached =
    record.retiredAt === undefined ? session.registrationPayloads.get(address) : undefined
  if (cached && registrationPayloadDeadline(cached) * 1000 > session.page.now() + BROADCAST_WAIT_MS)
    return cached
  const payload = await rebuild(front, wallet.networkId, record, keys, session)
  if (!("deferred" in payload)) session.registrationPayloads.set(address, payload)
  return payload
}

/**
 * What publishes a registration's address, and the unlocked account that sends it. A deferral while
 * the wallet is locked or the rebuild must wait; throws `deposit.addressRetired` when nothing is
 * left to publish.
 */
export async function registrationBroadcastPayload(
  wallet: ObsidionWallet,
  front: RegistrationRebuildFront,
  record: PendingRegistrationRecord,
  session: RegistrationBroadcastStores,
): Promise<
  { payload: RegistrationBroadcastPayload; account: ObsidionAccount } | BroadcastDeferral
> {
  const keys = await publisherKeys(wallet, record, session)
  if ("deferred" in keys) return keys
  const payload = await livePayload(wallet, front, record, keys, session)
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
  const sweepsOwed = (record: PendingRegistrationRecord, job: BroadcastJobOf<"registration">) =>
    registrationSweepsOwed(session.page, getAddress(record.sipaAddress), job.relays)

  const seen = (record: PendingRegistrationRecord, sinceBlock?: number) =>
    registrationBroadcastSeen(session.sipaDeposits, record, session.page, wallet, sinceBlock)
  /**
   * Whether the chain holds the recovery entries. The first broadcast posts them beside its `SIPA`
   * event, and a reorg drops every later one with it, so any event of the address shows them.
   */
  const entriesPosted = async (record: PendingRegistrationRecord) =>
    record.broadcast && (await seen(record))
  return {
    landed: async (job) => {
      const record = recordOf(job)
      // A retired address is not published: its job stays for the rebuild that renews it.
      if (!record || record.retiredAt !== undefined) return false
      if (await seen(record, job.republishSince)) return true
      // Posted, and it holds nothing or a request can still run: nothing is left to ask. A job with
      // no requests on record never reads as covered.
      if (!job.relays || !(await entriesPosted(record))) return false
      return (await sweepsOwed(record, job)).length === 0
    },
    send: async (job, attempt) => {
      const record = recordOf(job)
      // An address the registration moved off (a refund at the earned price) closed as replaced:
      // it is recovered, not swept.
      if (!record) throw new WalletError("deposit.addressRetired", "registration ended")
      const retired = record.retiredAt !== undefined
      // Funds reached an address no sweep of this wallet lands at: they are only recovered.
      if (retired && registrationFundsCommitted(record))
        throw new WalletError("deposit.addressRetired", "registration address retired")
      const keys = await publisherKeys(wallet, record, session)
      if ("deferred" in keys) return keys
      if (retired) {
        // The rebuild renews the address, or ends it. A payload says it derives again.
        const payload = await livePayload(wallet, front, record, keys, session)
        return "deferred" in payload ? payload : broadcastDeferral(session.page.now())
      }
      const posted = await entriesPosted(record)
      const sweeps = await sweepsOwed(record, job)
      // Decided before the payload: a rebuild signs again, and the claim server limits those.
      if (posted && sweeps.length === 0)
        return broadcastDeferral(session.page.now() + BROADCAST_WAIT_MS, "relay")
      const payload = await livePayload(wallet, front, record, keys, session)
      if ("deferred" in payload) return payload
      const broadcast = createRegistrationBroadcaster({
        wallet,
        account: keys.account,
        contractService: await contractService.ready(),
        handle: record.tag,
        session,
      })
      // The payload stays for the broadcast that follows the funds, which requests the sweep.
      const sent = await broadcast(payload, attempt, { posted, sweeps })
      if (typeof sent === "string") await session.registrations.broadcastSent(job.address)
      return sent
    },
    // A broadcast found on chain, e.g. one an earlier page sent before it could stamp the record.
    onLanded: async (job) => {
      if (recordOf(job)?.broadcast === false) await session.registrations.broadcastSent(job.address)
    },
  }
}
