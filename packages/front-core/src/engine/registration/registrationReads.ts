/**
 * A session's registrations as its surfaces read them: the loaded records and the one behind a
 * SIPA, the close a claim's outcome writes, the presentation gate that keeps an unconfirmed tag
 * rendering as claiming-in-progress until a confirmation write settles the identity, the logout
 * gate, and the one-shot notice a lost name owes the user.
 */
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { Address, Hex } from "viem"
import { matchWireNameHash } from "../../core/services/wireDomain"
import type { RegistrationClose, StartWith } from "../../oxide/oxideRegistration"
import { stageIdentity, type WalletIdentity } from "../account/identity"
import { l1PublicClient, type PageChainConfig } from "../page/pageChain"
import type { Session } from "../session/session"
import type { RecordSet } from "../store/persistentStore"
import { cacheNameClaimFromLog, type ConfirmedClaimSubject } from "./nameClaimLog"
import { requireTupleField, type RegistrationPageChain } from "./registrationFacts"
import {
  isRegistrationEscalated,
  isTerminalRegistrationPhase,
  type PendingRegistrationRecord,
} from "./registrationRecord"
import { latestFailedRegistration, registrationAt, type RegistrationStore } from "./registrations"

/** A session's registrations, as the reads below take them. */
export type RegistrationReads = Pick<RegistrationStore, "view">

/** Where a confirmed claim's on-chain artifact is cached. */
export type NameClaimCache = Pick<Session["nameClaims"], "put">

/**
 * The session's registrations. A session is handed out once they have loaded, so an unloaded
 * view is a read made too early.
 */
export function loadedRegistrations(
  registrations: RegistrationReads,
): readonly PendingRegistrationRecord[] {
  return loadedRecordsOf(registrations.view.get())
}

/** `loadedRegistrations` over the records the view holds. */
export function loadedRecordsOf(
  view: RecordSet<PendingRegistrationRecord>,
): readonly PendingRegistrationRecord[] {
  if (!view.loaded && !view.failed)
    throw new WalletError("wallet.notReady", "registrations not loaded")
  return view.records
}

/**
 * The registrations a funds path routes on: records that cannot be read are unknown, never none,
 * so the path holds.
 */
export function knownRegistrations(
  registrations: RegistrationReads,
): readonly PendingRegistrationRecord[] {
  if (registrations.view.get().failed)
    throw new WalletError("wallet.notReady", "registrations could not be read")
  return loadedRegistrations(registrations)
}

/**
 * The pending registration behind a rail-tracked SIPA, if this deposit funds a name claim. The
 * deposit rail's exit surface routes on this: a registration SIPA's create2 binds the registration
 * intent (registration implementation, non-resweepable), so only the registration sweep can ever
 * move it — the plain deposit sweep fails its address parity check by construction.
 */
export function registrationRecordForSipa(
  registrations: RegistrationReads,
  sipaAddress: string,
): PendingRegistrationRecord | null {
  return registrationAt(knownRegistrations(registrations), sipaAddress)
}

/** Maps an on-chain nameHash back to a locally-known plaintext tag (adoption gate). */
export async function resolveLocalTag(
  nameHash: Hex,
  chain: Pick<RegistrationPageChain, "oxideTuple">,
  identity: WalletIdentity | null,
): Promise<string | null> {
  if (!identity) return null
  const tuple = await chain.oxideTuple.read()
  const ensDomain = requireTupleField(tuple, "ensDomain")
  return matchWireNameHash(identity.handle, ensDomain, nameHash)
}

/**
 * A close the Registry, the claim server or a moved derivation decided. A lost name retracts the
 * identity that presents it, in the same write: a lost name is never shown as owned.
 */
export async function closeRegistration(
  session: Pick<Session, "registrations" | "namespace" | "database" | "identity">,
  record: PendingRegistrationRecord,
  event: RegistrationClose,
): Promise<void> {
  const lost = event.type === "replaced" || event.outcome !== "confirmed"
  const { registrations, namespace, database, identity } = session
  await database.write(async (w) => {
    await registrations.apply(record.sipaAddress, event, w.scoped(namespace.prefix))
    if (lost && isIdentityRecord(identity.get().value, record))
      stageIdentity(w, namespace.prefix, null)
  })
}

/**
 * Starts a record whose account moved to another L2 address, and moves the identity there in the
 * same write: the open registration is the record the identity's address names, so neither is
 * ever seen without the other. The caller hears none of the start's changes: the record it replaces
 * already reported its address.
 */
export const startMovingIdentity =
  (session: Pick<Session, "namespace" | "database">, identity: WalletIdentity): StartWith =>
  (start) =>
    session.database.write(async (w) => {
      const record = await start(w.scoped(session.namespace.prefix))
      stageIdentity(w, session.namespace.prefix, { ...identity, address: record.l2Address })
      return record
    })

/**
 * The NameClaim cache write for a session that saw confirmation itself — a precheck that found the
 * name already ours, or a sponsor 409 disambiguated to our own account. Fire-and-forget by
 * construction: a missing entry costs the first sponsored batch one log scan, so it must never sit
 * in front of the flow that produced it.
 */
export function cacheConfirmedNameClaim(
  nameClaims: NameClaimCache,
  {
    config,
    chain,
  }: {
    config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">
    chain: Pick<RegistrationPageChain, "oxideTuple">
  },
  subject: ConfirmedClaimSubject,
): void {
  void bestEffort(
    "registration.nameClaimUncached",
    (async () => {
      const tuple = await chain.oxideTuple.read()
      const registry = requireTupleField(tuple, "registry") as Address
      await cacheNameClaimFromLog(nameClaims, l1PublicClient(config), registry, subject)
    })(),
  )
}

/** Whether `record` is the claim of the identity the session presents. */
export const isIdentityRecord = (
  identity: WalletIdentity | null,
  record: PendingRegistrationRecord,
): identity is WalletIdentity =>
  identity?.handle === record.tag &&
  identity.address.toLowerCase() === record.l2Address.toLowerCase()

/**
 * True while the identity must render as claiming-in-progress: its tag's record exists and is not
 * confirmed, or the records failed to load. A failed record keeps it true, so a name the chain
 * refused is never shown as owned. So does an unread recovery notice: `needs_recovery` closes the
 * record `confirmed`.
 */
export function isTagPresentationPending(
  registrations: RegistrationReads,
  identity: WalletIdentity | null,
): boolean {
  return tagPresentationPendingOf(registrations.view.get(), identity)
}

/** `isTagPresentationPending` over the records the view holds. */
export function tagPresentationPendingOf(
  view: RecordSet<PendingRegistrationRecord>,
  identity: WalletIdentity | null,
): boolean {
  // Records that failed to load are unknown, never none: the tag keeps rendering as claiming.
  if (identity?.handle && view.failed) return true
  const record = [...loadedRecordsOf(view)]
    .sort((a, b) => b.startTime - a.startTime)
    .find((r) => isIdentityRecord(identity, r))
  if (!record) return false
  return record.phase !== "confirmed" || recoveryOwed(record)
}

/** The recovery notice is still the user's to read. */
const recoveryOwed = (record: PendingRegistrationRecord) =>
  record.notice?.recovery === true && record.notice.acknowledged !== true

/**
 * Whether the record's address was published: its broadcast was sent, though it may not have landed
 * yet (the address's broadcast job in `sipaDeposits` says when it does), or its predecessor spent the
 * rail, so it is never broadcast and only a manual sweep registers it.
 */
export function registrationAddressPublished(record: PendingRegistrationRecord): boolean {
  return record.broadcast || record.replaced?.broadcastSpent === true
}

// ── Logout gate ────────────────────────────────────────────────────────────────

/**
 * Whether a claim for this wallet on this chain is still being driven. Logout is refused while one
 * is; an escalated record has stopped retrying on its own and no longer holds the user.
 */
export function logoutBlockedByRegistration(
  records: readonly PendingRegistrationRecord[],
  identity: WalletIdentity | null,
  nowMs: number,
): boolean {
  if (!identity) return false
  const address = identity.address.toLowerCase()
  return records.some(
    (r) =>
      !isTerminalRegistrationPhase(r.phase) &&
      r.l2Address.toLowerCase() === address &&
      !isRegistrationEscalated(r, nowMs),
  )
}

export function isLogoutBlockedByRegistration(
  session: Pick<Session, "registrations" | "identity"> & { page: Pick<Session["page"], "now"> },
): boolean {
  const { registrations, identity, page } = session
  // Records that cannot be read may hold funds in flight.
  if (registrations.view.get().failed) return true
  return logoutBlockedByRegistration(
    loadedRegistrations(registrations),
    identity.get().value,
    page.now(),
  )
}

// ── Lost-race notice ───────────────────────────────────────────────────────────

/** A lost name the user has not been told about: which tag went, and which steer to offer.
 *  `recovery` means the account holds a different name — steer to enter, never to a new claim. */
export interface LostRegistrationNotice {
  kind: "taken" | "failed" | "recovery"
  tag: string
}

/** The record whose loss the user has not been told about: a recovery first, else a failure. */
function owedNotice(registrations: RegistrationReads): PendingRegistrationRecord | null {
  const records = loadedRegistrations(registrations)
  const recovery = [...records].sort((a, b) => b.startTime - a.startTime).find(recoveryOwed)
  if (recovery) return recovery
  const failed = latestFailedRegistration(records)
  return failed && !failed.notice?.acknowledged ? failed : null
}

/**
 * The lost outcome still owed to the user. Retraction wipes the identity but leaves the record, so
 * the steer survives the reload that a lost race otherwise sends the user through as a stranger.
 */
export function lostRegistrationNotice(
  registrations: RegistrationReads,
): LostRegistrationNotice | null {
  const record = owedNotice(registrations)
  if (!record) return null
  if (record.phase === "confirmed") return { kind: "recovery", tag: record.tag }
  return { kind: record.phase === "failed_taken" ? "taken" : "failed", tag: record.tag }
}

/** One-shot: the notice renders until the user takes it in, and a later loss surfaces its own. */
export async function acknowledgeLostRegistration(
  registrations: Pick<RegistrationStore, "view" | "apply">,
): Promise<void> {
  const record = owedNotice(registrations)
  if (record) await registrations.apply(record.sipaAddress, { type: "noticeAcknowledged" })
}
