/**
 * Web glue for the optimistic-registration machine: the detection deps over a session's stores,
 * the presentation gate that keeps an unconfirmed tag rendering as claiming-in-progress until a
 * confirmation write settles the identity, and the one-shot notice a lost name owes the user.
 */
import {
  buildDetectionDeps,
  cacheNameClaimFromLog,
  currentRegistration,
  hasCustody,
  isIdentityRecord,
  latestFailedRegistration,
  latestRegistration,
  loadedRegistrations,
  isRegistrationEscalated,
  isTerminalRegistrationPhase,
  registrationAt,
  registrationUiState,
  signedSchedule,
  stageIdentity,
  useStore,
  type ConfirmedClaimSubject,
  type DetectionDeps,
  type OxideResumeDeps,
  type PendingRegistrationRecord,
  type RegistrationScheduleAnswer,
  type RegistrationStore,
  type WalletIdentity,
} from "@obsidion/front-core"
import type { Address } from "viem"

import { requireTupleField } from "@obsidion/front-core"
import { l1PublicClient } from "../../config/oxideTuple"
import { WalletError, bestEffort } from "@obsidion/core/errors"
import type { WebWalletConfig } from "../../config/env"
import type { PageFacts } from "../../session/pageChain"
import { fireOnboardingEvent } from "../../lib/analytics"
import { useSession, type Session, type SessionDeps } from "../../session/session"
import { rememberUsertag } from "../../platform/auth/WebPasskeyIdentityMap"
import type { SignupStash } from "./signupStash"

/** A session's registrations, as the reads below take them. */
export type Registrations = Pick<RegistrationStore, "view">

/**
 * The registrations a funds path routes on: records that cannot be read are unknown, never none,
 * so the path holds.
 */
export function knownRegistrations(
  registrations: Registrations,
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
  registrations: Registrations,
  sipaAddress: string,
): PendingRegistrationRecord | null {
  return registrationAt(knownRegistrations(registrations), sipaAddress)
}

/**
 * The schedule a registration SIPA's sweep is priced against, for the SIPA deposit lane. Only the
 * amounts the claim was signed on count, and only while they still name the fee the address
 * committed to, since one priced otherwise cannot register that address.
 *
 * Undefined for an address this wallet never registered, which the lane classifies as a plain
 * deposit. Unsweepable for a closed record, and for a live one whose terms moved off the committed
 * fee: neither can be registered at the fee its address commits to, so recovery is the only exit
 * left. Null only while a live record's terms are simply missing — the floor is this wallet's to
 * know, so the lane holds rather than classifying against a floor it does not have.
 */
export function registrationScheduleForSipa(
  registrations: Registrations,
  sipaAddress: string,
): RegistrationScheduleAnswer {
  const record = registrationRecordForSipa(registrations, sipaAddress)
  if (!record) return undefined
  if (isTerminalRegistrationPhase(record.phase)) return "unsweepable"
  const amounts = signedSchedule(record.terms)
  if (!amounts) return null
  if (amounts.fee !== BigInt(record.fee)) return "unsweepable"
  return amounts
}

// ── Detection deps + tick ──────────────────────────────────────────────────────

/**
 * The detection tick the web runs, exported here rather than imported from front-core by each
 * caller: the UI capture's registration fixture replaces this module to hold its seeded records
 * still.
 */
export { runDetectionTick } from "@obsidion/front-core"

/** The session stores a detection tick reads and writes; a forced tick also owes broadcasts. */
export type DetectionStores = Pick<
  Session,
  "registrations" | "sipaDeposits" | "nameClaims" | "identity" | "page"
> &
  Pick<SessionDeps, "namespace" | "database" | "device"> & {
    oweRegistrationBroadcast?: OxideResumeDeps["oweBroadcast"]
    signup: Pick<SignupStash, "grantToken" | "clearGrant">
  }

/** The detection deps over the web's stores: a confirmed tag is remembered for the passkey. */
export function buildWebDetectionDeps(
  config: WebWalletConfig,
  session: DetectionStores,
  extras: Pick<OxideResumeDeps, "getSignDeps"> = {},
): Promise<DetectionDeps> {
  return buildDetectionDeps(session, {
    rememberTag: (tag) => {
      const { credentialId } = session.device.get()
      if (credentialId) {
        void bestEffort(
          "unknown",
          rememberUsertag(session.database, config.rpId, credentialId, tag),
        )
      }
    },
    onConfirmed: fireTagClaimed,
    ...extras,
  })
}

/**
 * Deposit → confirmed comes from the durable record, so it survives the reload that a per-tab
 * analytics session does not. `fundedAt` is the closest custody marker in the deposit model.
 */
function fireTagClaimed(record: PendingRegistrationRecord): void {
  if (record.fundedAt === undefined) return
  fireOnboardingEvent("onboarding_tag_claimed", {
    custody_to_confirmed_ms: Date.now() - record.fundedAt,
  })
}

function warnCacheFailure(err: unknown): void {
  console.warn("[webRegistration] NameClaim cache write failed:", err)
}

/**
 * The same cache write for a session that saw confirmation itself — a precheck that found the name
 * already ours, or a sponsor 409 disambiguated to our own account. Fire-and-forget by construction:
 * a missing entry costs the first sponsored batch one log scan, so it must never sit in front of
 * the flow that produced it.
 */
export function cacheConfirmedNameClaim(
  nameClaims: Pick<Session["nameClaims"], "put">,
  { config, chain }: PageFacts,
  subject: ConfirmedClaimSubject,
): void {
  void (async () => {
    const tuple = await chain.oxideTuple.read()
    const registry = requireTupleField(tuple, "registry") as Address
    await cacheNameClaimFromLog(nameClaims, l1PublicClient(config), registry, subject)
  })().catch(warnCacheFailure)
}

// ── Tag presentation gate ──────────────────────────────────────────────────────

/**
 * True while the identity must render as claiming-in-progress: its tag's record exists and is not
 * confirmed, or the records failed to load. A failed record keeps it true, so a name the chain
 * refused is never shown as owned. So does an unread recovery notice: `needs_recovery` closes the
 * record `confirmed`.
 */
export function isTagPresentationPending(
  registrations: Registrations,
  identity: WalletIdentity | null,
): boolean {
  // Records that failed to load are unknown, never none: the tag keeps rendering as claiming.
  if (identity?.handle && registrations.view.get().failed) return true
  const record = [...loadedRegistrations(registrations)]
    .sort((a, b) => b.startTime - a.startTime)
    .find((r) => isIdentityRecord(identity, r))
  if (!record) return false
  return record.phase !== "confirmed" || recoveryOwed(record)
}

/** The recovery notice is still the user's to read. */
const recoveryOwed = (record: PendingRegistrationRecord) =>
  record.notice?.recovery === true && record.notice.acknowledged !== true

/** Re-renders on the records of the session the view runs in, and reads them. */
function useRegistrationReads(): Registrations {
  const session = useSession()
  useStore(session.registrations.view)
  return session.registrations
}

/** Render-level gate for home/deposit tag surfaces; also gates DepositScreen's mount effects. */
export function useTagPresentationPending(): boolean {
  const registrations = useRegistrationReads()
  return isTagPresentationPending(registrations, useStore(useSession().identity).value)
}

/**
 * True once the open record is past the silent-retry bounds. Background ticks are detection-only
 * from here, so the claiming copy must stop reading as "any moment now" and steer to the pending
 * step's manual retry.
 */
export function useRegistrationEscalated(): boolean {
  const registrations = useRegistrationReads()
  const { wallClock } = useSession().page
  const now = useStore(wallClock)
  return (
    registrationUiState(currentRegistration(loadedRegistrations(registrations)), now) ===
    "escalated"
  )
}

/**
 * True for an open record whose address the relayer never heard about and whose background driver
 * has stopped re-sending it. Only the pending step's forced retry publishes it now, so no surface
 * may ask for a deposit at it: money sent there is not swept until the claim is published.
 */
export function useRegistrationPublishStalled(record: PendingRegistrationRecord | null): boolean {
  const escalated = useRegistrationEscalated()
  return record !== null && !record.broadcast && escalated
}

// ── Logout gate ────────────────────────────────────────────────────────────────

/**
 * Whether a claim for this wallet on this chain is still being driven. Logout is refused while one
 * is; an escalated record has stopped retrying on its own and no longer holds the user.
 */
export function logoutBlockedByRegistration(
  records: readonly PendingRegistrationRecord[],
  identity: WalletIdentity | null,
  nowMs: number = Date.now(),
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
  session: Pick<Session, "registrations" | "identity">,
): boolean {
  const { registrations, identity } = session
  // Records that cannot be read may hold funds in flight.
  if (registrations.view.get().failed) return true
  return logoutBlockedByRegistration(loadedRegistrations(registrations), identity.get().value)
}

// ── Lost-race notice ───────────────────────────────────────────────────────────

/** A lost name the user has not been told about: which tag went, and which steer to offer.
 *  `recovery` means the account holds a different name — steer to enter, never to a new claim. */
export interface LostRegistrationNotice {
  kind: "taken" | "failed" | "recovery"
  tag: string
}

/** The record whose loss the user has not been told about: a recovery first, else a failure. */
function owedNotice(registrations: Registrations): PendingRegistrationRecord | null {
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
  registrations: Registrations,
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

/**
 * The user gave up on the open claim. Closing the record is what reopens the tag surfaces: while
 * it stays open the deposit gate stays shut. The pending identity goes with it — the name may yet
 * land on chain, and a name the wallet no longer tracks must never be presented as owned.
 *
 * Refused (`false`) while the op may still land: a stamped attempt or a promoted hash means the
 * bundler could hold it, and closing the record would discard the only watcher for a name about to
 * become the user's. Those settle to confirmed or failed on their own, and both have a flow.
 */
export async function abandonPendingRegistration(
  session: Pick<Session, "registrations" | "namespace" | "database" | "identity">,
  account?: string,
): Promise<boolean> {
  const records = loadedRegistrations(session.registrations)
  const record = account ? latestRegistration(records, account) : currentRegistration(records)
  if (!record) return true
  if (hasCustody(record)) return false
  const identity = session.identity.get().value
  // A pending identity must never be presented as owned.
  const retract =
    (!account || isIdentityRecord(identity, record)) &&
    isTagPresentationPending(session.registrations, identity)
  const { registrations, namespace, database } = session
  await database.write(async (w) => {
    await registrations.apply(record.sipaAddress, { type: "abandoned" }, w.scoped(namespace.prefix))
    if (retract) stageIdentity(w, namespace.prefix, null)
  })
  return true
}
