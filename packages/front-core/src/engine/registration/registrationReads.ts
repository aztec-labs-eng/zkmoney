import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { Address, Hex } from "viem"
import { matchWireNameHash } from "../../core/services/wireDomain"
import type { RegistrationClose } from "../../oxide/oxideRegistration"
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

export type RegistrationReads = Pick<RegistrationStore, "view">

export type NameClaimCache = Pick<Session["nameClaims"], "put">

export function loadedRegistrations(
  registrations: RegistrationReads,
): readonly PendingRegistrationRecord[] {
  return loadedRecordsOf(registrations.view.get())
}

export function loadedRecordsOf(
  view: RecordSet<PendingRegistrationRecord>,
): readonly PendingRegistrationRecord[] {
  if (!view.loaded && !view.failed)
    throw new WalletError("wallet.notReady", "registrations not loaded")
  return view.records
}

export function knownRegistrations(
  registrations: RegistrationReads,
): readonly PendingRegistrationRecord[] {
  if (registrations.view.get().failed)
    throw new WalletError("wallet.notReady", "registrations could not be read")
  return loadedRegistrations(registrations)
}

export function registrationRecordForSipa(
  registrations: RegistrationReads,
  sipaAddress: string,
): PendingRegistrationRecord | null {
  return registrationAt(knownRegistrations(registrations), sipaAddress)
}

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

export const isIdentityRecord = (
  identity: WalletIdentity | null,
  record: PendingRegistrationRecord,
): identity is WalletIdentity =>
  identity?.handle === record.tag &&
  identity.address.toLowerCase() === record.l2Address.toLowerCase()

export function isTagPresentationPending(
  registrations: RegistrationReads,
  identity: WalletIdentity | null,
): boolean {
  return tagPresentationPendingOf(registrations.view.get(), identity)
}

export function tagPresentationPendingOf(
  view: RecordSet<PendingRegistrationRecord>,
  identity: WalletIdentity | null,
): boolean {
  if (identity?.handle && view.failed) return true
  const record = [...loadedRecordsOf(view)]
    .sort((a, b) => b.startTime - a.startTime)
    .find((r) => isIdentityRecord(identity, r))
  if (!record) return false
  return record.phase !== "confirmed" || recoveryOwed(record)
}

const recoveryOwed = (record: PendingRegistrationRecord) =>
  record.notice?.recovery === true && record.notice.acknowledged !== true

export function registrationAddressPublished(record: PendingRegistrationRecord): boolean {
  return record.broadcast || record.replaced?.broadcastSpent === true
}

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
  if (registrations.view.get().failed) return true
  return logoutBlockedByRegistration(
    loadedRegistrations(registrations),
    identity.get().value,
    page.now(),
  )
}

export interface LostRegistrationNotice {
  kind: "taken" | "failed" | "recovery"
  tag: string
}

function owedNotice(registrations: RegistrationReads): PendingRegistrationRecord | null {
  const records = loadedRegistrations(registrations)
  const recovery = [...records].sort((a, b) => b.startTime - a.startTime).find(recoveryOwed)
  if (recovery) return recovery
  const failed = latestFailedRegistration(records)
  return failed && !failed.notice?.acknowledged ? failed : null
}

export function lostRegistrationNotice(
  registrations: RegistrationReads,
): LostRegistrationNotice | null {
  const record = owedNotice(registrations)
  if (!record) return null
  if (record.phase === "confirmed") return { kind: "recovery", tag: record.tag }
  return { kind: record.phase === "failed_taken" ? "taken" : "failed", tag: record.tag }
}

export async function acknowledgeLostRegistration(
  registrations: Pick<RegistrationStore, "view" | "apply">,
): Promise<void> {
  const record = owedNotice(registrations)
  if (record) await registrations.apply(record.sipaAddress, { type: "noticeAcknowledged" })
}
