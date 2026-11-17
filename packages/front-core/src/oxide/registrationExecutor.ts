/**
 * Builds a registration's broadcast for the ledger, and for the ticket claim that sends it: the
 * session's own payload while its claim is live, else a rebuild once the wallet is unlocked.
 */
import { WalletError } from "@obsidion/core/errors"
import type { RegistrationSchedule } from "@obsidion/core/types"
import type { ObsidionAccount } from "@obsidion/sdk"
import { rememberReissuedClaim } from "../core/registration/registrationTerms"
import {
  isTerminalRegistrationPhase,
  type PendingRegistrationRecord,
} from "../engine/registrationRecord"
import { registrationAt, type RegistrationStore } from "../engine/registrations"
import {
  BROADCAST_WAIT_MS,
  BroadcastDeferred,
  type BroadcastExecutor,
  type BroadcastJobOf,
} from "../engine/sipaBroadcasts"
import type { SipaDeposits } from "../engine/sipaDeposits"
import {
  rebuildRegistrationBroadcast,
  type OxideSignDeps,
  type RegistrationBroadcaster,
  type RegistrationBroadcastPayload,
} from "./oxideRegistration"

/** When the sweep stops accepting the payload: its claim's deadline, or its signed terms' if sooner. */
export function payloadDeadlineMs(payload: RegistrationBroadcastPayload): number {
  const claim = payload.domainAuth.deadline
  const terms = payload.signedTerms.deadline
  return Number(terms > 0n && terms < claim ? terms : claim) * 1000
}

/** Payloads a session just signed, by lowercase address, so the first attempt needs no re-sign. */
export type RegistrationPayloads = Map<string, RegistrationBroadcastPayload>

/** The unlocked account, and what re-signs a registration's broadcast with its keys. */
export interface UnlockedRegistrant {
  account: ObsidionAccount
  signDeps(record: PendingRegistrationRecord): Promise<OxideSignDeps>
}

/** What picks a registration's payload: the session's own, else one rebuilt and re-signed. */
export interface RegistrationPayloadDeps {
  registrationPayloads: RegistrationPayloads
  registrations: Parameters<typeof rememberReissuedClaim>[0]
  /** The unlocked account without a ceremony; undefined while locked. */
  unlocked(): Promise<UnlockedRegistrant | undefined>
  /** What a rebuild reads, and closes the record through. */
  resumeDeps(): Promise<Parameters<typeof rebuildRegistrationBroadcast>[0]>
  /** Takes the schedule a re-issued claim signs. */
  reportSchedule(schedule: RegistrationSchedule): void
  now(): number
}

/** What a registration's broadcasts read and call. */
export interface RegistrationExecutorDeps extends RegistrationPayloadDeps {
  registrations: RegistrationPayloadDeps["registrations"] & Pick<RegistrationStore, "broadcastSent">
  /** The account's registration records. Throws while they cannot be read. */
  records(): readonly PendingRegistrationRecord[]
  /** Whether the record's broadcast mined, from `sinceBlock` on when given. Throws when unknown. */
  broadcastSeen(record: PendingRegistrationRecord, sinceBlock?: number): Promise<boolean>
  /**
   * What sends `account`'s broadcast for the tag `handle`. Throws when its rail cannot sponsor
   * `account`, before a payload is picked. Absent on a host with no sponsor yet.
   */
  broadcaster?(account: ObsidionAccount, handle: string): Promise<RegistrationBroadcaster>
}

/**
 * Owe a registration's broadcast. `payload` is the session's own, so the first attempt reuses it;
 * `now` drops a backoff, for the user's own retry.
 */
export async function oweRegistrationBroadcast(
  stores: {
    registrationPayloads: RegistrationPayloads
    sipaDeposits: Pick<SipaDeposits, "oweBroadcast" | "apply">
  },
  wakeBroadcasts: () => void,
  record: Pick<PendingRegistrationRecord, "account" | "sipaAddress">,
  opts: { payload?: RegistrationBroadcastPayload; now?: boolean } = {},
): Promise<void> {
  const address = record.sipaAddress.toLowerCase()
  if (opts.payload) stores.registrationPayloads.set(address, opts.payload)
  await stores.sipaDeposits.oweBroadcast(address, {
    kind: "registration",
    source: { type: "registration", account: record.account },
  })
  if (opts.now) await stores.sipaDeposits.apply(address, { type: "broadcastRetry" })
  wakeBroadcasts()
}

/** The broadcast for a record whose session payload is gone: re-derived and re-signed. */
async function rebuild(
  deps: RegistrationPayloadDeps,
  record: PendingRegistrationRecord,
  unlocked: UnlockedRegistrant,
): Promise<RegistrationBroadcastPayload> {
  const signDeps = await unlocked.signDeps(record)
  const { accountService } = signDeps
  const result = await rebuildRegistrationBroadcast(await deps.resumeDeps(), record, {
    ...signDeps,
    accountService: {
      // A re-issued claim carries a new hold, and the stored terms follow it.
      signDomain: async (...args: Parameters<typeof accountService.signDomain>) => {
        const claim = await accountService.signDomain(...args)
        rememberReissuedClaim(deps.registrations, record, claim, deps.reportSchedule)
        return claim
      },
    },
  })
  if (result.kind === "payload") return result.payload
  if (result.kind === "wait") throw new BroadcastDeferred(deps.now() + result.ms)
  throw new WalletError("deposit.addressRetired", result.kind)
}

/** The unlocked account the record belongs to. Defers while there is none. */
async function unlockedOwner(
  deps: RegistrationPayloadDeps,
  record: PendingRegistrationRecord,
): Promise<UnlockedRegistrant> {
  if (isTerminalRegistrationPhase(record.phase))
    throw new WalletError("deposit.addressRetired", "registration ended")
  if (record.replaced?.broadcastSpent)
    throw new WalletError("deposit.addressRetired", "registration broadcast spent")
  const unlocked = await deps.unlocked()
  const owned =
    unlocked?.account.getAddress().toString().toLowerCase() === record.l2Address.toLowerCase()
  if (!unlocked || !owned) throw new BroadcastDeferred(deps.now() + BROADCAST_WAIT_MS, "unlock")
  return unlocked
}

/** The session's own payload while its claim and terms hold, else one rebuilt and re-signed. */
async function payloadFor(
  deps: RegistrationPayloadDeps,
  record: PendingRegistrationRecord,
  unlocked: UnlockedRegistrant,
): Promise<RegistrationBroadcastPayload> {
  // A cached payload whose claim or signed terms have lapsed would be refused at the sweep.
  const cached = deps.registrationPayloads.get(record.sipaAddress.toLowerCase())
  const fresh =
    cached && payloadDeadlineMs(cached) > deps.now() + BROADCAST_WAIT_MS ? cached : undefined
  return fresh ?? (await rebuild(deps, record, unlocked))
}

/**
 * What publishes a registration's address, and the unlocked account that sends it: the session's
 * own payload while its claim and terms hold, else one rebuilt and re-signed. Throws
 * `BroadcastDeferred` while the wallet is locked or the rebuild must wait, and `BroadcastAbandoned`
 * when nothing is left to publish.
 */
export async function registrationBroadcastPayload(
  deps: RegistrationPayloadDeps,
  record: PendingRegistrationRecord,
): Promise<{ payload: RegistrationBroadcastPayload; account: ObsidionAccount }> {
  const unlocked = await unlockedOwner(deps, record)
  return { payload: await payloadFor(deps, record, unlocked), account: unlocked.account }
}

/** What the broadcasts task runs for a registration's deposit address. */
export function registrationBroadcastExecutor(
  deps: RegistrationExecutorDeps,
): BroadcastExecutor<BroadcastJobOf<"registration">> {
  const recordOf = (job: BroadcastJobOf<"registration">) =>
    registrationAt(deps.records(), job.address)

  return {
    landed: async (job) => {
      const record = recordOf(job)
      if (!record) return false
      return deps.broadcastSeen(record, job.republishSince)
    },
    send: async (job, attempt) => {
      const record = recordOf(job)
      // An address the registration moved off (a refund at the earned price) closed as replaced:
      // it is recovered, not swept.
      if (!record) throw new WalletError("deposit.addressRetired", "registration ended")
      const unlocked = await unlockedOwner(deps, record)
      // A rebuild re-signs the claim, which spends one of the tag's claim attempts, so the rail is
      // checked first: a host with no sponsor waits, and a sponsor that refuses fails the attempt.
      if (!deps.broadcaster) throw new BroadcastDeferred(deps.now() + BROADCAST_WAIT_MS)
      const broadcast = await deps.broadcaster(unlocked.account, record.tag)
      const txHash = await broadcast(await payloadFor(deps, record, unlocked), attempt)
      deps.registrationPayloads.delete(job.address)
      await deps.registrations.broadcastSent(job.address)
      return txHash
    },
    // A broadcast found on chain, e.g. one an earlier page sent before it could stamp the record.
    onLanded: async (job) => {
      deps.registrationPayloads.delete(job.address)
      if (recordOf(job)?.broadcast === false) await deps.registrations.broadcastSent(job.address)
    },
  }
}
