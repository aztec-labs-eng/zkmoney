/**
 * The optimistic-registration machine over a session's stores: the detection tick and what a
 * confirmation owes, and the schedule a registration SIPA's sweep is priced against. Detection
 * needs no PXE, no unlock, and no credential — a read-only account-service client plus public RPC.
 */
import { bestEffort } from "@obsidion/core/errors"
import {
  cacheNameClaimFromLog,
  closeRegistration,
  createOxideL1Reader,
  createRegistrationDepositReader,
  currentRegistration,
  deploymentSipaRoute,
  isIdentityRecord,
  isTerminalRegistrationPhase,
  latestRegistration,
  loadedRegistrations,
  registrationAt,
  registrationRecordForSipa,
  requireTupleField,
  resolveLocalTag,
  resumeOxideRegistration,
  scheduleSource,
  warnNameClaimCacheFailure,
  type NameClaimCache,
  type OxideResume,
  type OxideResumeDeps,
  type Page,
  type PendingRegistrationRecord,
  type RegistrationReads,
  type RegistrationScheduleAnswer,
  type ResumeOptions,
  type Session,
  type SignupStash,
} from "@obsidion/front-core/headless"
import { OxideSipaIntent } from "@obsidion/sdk"
import type { PublicClient } from "viem"
import { signedSchedule } from "../../registration/registrationAsk"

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
  registrations: RegistrationReads,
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

/** What a confirmation owes the front: the passkey's remembered tag, and the claimed event. */
export interface DetectionFront {
  /** Remembers `tag` as the name the session's passkey signs in with. */
  rememberTag(tag: string): Promise<void>
  /** Reports a claim confirmed `custodyToConfirmedMs` after its deposit was first held. */
  tagClaimed(custodyToConfirmedMs: number): void
}

/** The resume machine's deps plus the L1 client a confirmed tick reuses for the NameClaim cache. */
export interface DetectionDeps extends OxideResumeDeps {
  publicClient: PublicClient
  nameClaims: NameClaimCache
  identity: Session["identity"]
  signup: DetectionStores["signup"]
  /** Wall time, ms epoch. */
  now: () => number
  front: DetectionFront
}

/** The session stores a detection tick reads and writes; a forced tick also owes broadcasts. */
export type DetectionStores = Pick<
  Session,
  "registrations" | "sipaDeposits" | "nameClaims" | "identity" | "namespace" | "database"
> & {
  page: Pick<Page, "chain" | "pace" | "now" | "registrationTurn">
  oweRegistrationBroadcast?: OxideResumeDeps["oweBroadcast"]
  signup: Pick<SignupStash, "grantToken" | "clearGrant">
}

export async function buildDetectionDeps(
  session: DetectionStores,
  front: DetectionFront,
  extras: Pick<OxideResumeDeps, "getSignDeps"> = {},
): Promise<DetectionDeps> {
  const { tuple, env, publicClient } = await session.page.chain.oxideEnv.read()
  const { registrations, sipaDeposits, identity } = session
  return {
    env,
    l1: createOxideL1Reader(publicClient),
    publicClient,
    pace: session.page.pace,
    deposits: createRegistrationDepositReader({
      publicClient,
      registrationRoute: deploymentSipaRoute(tuple, OxideSipaIntent.Registration),
      registry: requireTupleField(tuple, "registry") as `0x${string}`,
      // Resolved from the registry, not the manifest: an absent or stale pin makes front-core
      // fall back to the registry, whose controller-era build has no schedule immutables.
      registrationController: await scheduleSource(session.page, publicClient as never),
      store: sipaDeposits,
      accepts: (factory) => session.page.chain.registrationFactoryAccepted(factory).read(),
      // The record holds no bearer material; the saved terms carry the signed amounts. The record
      // names the tag those terms priced, which one device's shared account cannot.
      termsFor: (account: string) => {
        const record = latestRegistration(loadedRegistrations(registrations), account)
        const amounts = signedSchedule(record?.terms)
        return record && amounts && amounts.fee === BigInt(record.fee)
          ? { fee: amounts.fee, minDeposit: amounts.min }
          : undefined
      },
    }),
    registrations,
    turn: session.page.registrationTurn,
    close: (record, event) => closeRegistration(session, record, event),
    nameClaims: session.nameClaims,
    identity,
    signup: session.signup,
    now: session.page.now,
    front,
    resolveLocalTag: (nameHash) =>
      resolveLocalTag(nameHash, session.page.chain, identity.get().value),
    sweepSent: async (sipa, txHash) =>
      void (await sipaDeposits.apply(sipa, { type: "sweepSent", txHash })),
    oweBroadcast: session.oweRegistrationBroadcast,
    // Only the pending step's forced retry supplies the sign deps a spent-rail renewal needs.
    ...extras,
  }
}

/** One detection tick and what a confirmation owes. */
export async function runDetectionTick(
  deps: DetectionDeps,
  opts: ResumeOptions = {},
): Promise<OxideResume> {
  // The tick may close the record it runs on, which `currentRegistration` then no longer finds.
  const records = loadedRegistrations(deps.registrations)
  const selected = opts.expectedRecord
    ? latestRegistration(records, opts.expectedRecord.account)
    : currentRegistration(records)
  const resume = await resumeOxideRegistration(deps, opts)
  const record =
    selected && registrationAt(loadedRegistrations(deps.registrations), selected.sipaAddress)
  if (resume.outcome === "confirmed" && record?.phase === "confirmed") {
    settleConfirmedTag(deps, record)
    applyConfirmedSideEffects(deps, record)
  }
  return resume
}

/**
 * What a confirmation owes beyond settling the identity: the claimed event and the NameClaim cache
 * the first sponsored batch subscribes with. Both are best-effort — identity settlement is
 * authoritative, and a missing cache entry costs only a recovery log scan at subscribe time.
 */
function applyConfirmedSideEffects(deps: DetectionDeps, record: PendingRegistrationRecord): void {
  // Deposit → confirmed comes from the durable record, so it survives the reload that a per-tab
  // analytics session does not. `fundedAt` is the closest custody marker in the deposit model.
  if (record.fundedAt !== undefined) deps.front.tagClaimed(deps.now() - record.fundedAt)
  void cacheNameClaimFromLog(deps.nameClaims, deps.publicClient, deps.env.registry, record).catch(
    warnNameClaimCacheFailure,
  )
}

/** The tag is confirmed: the session's passkey remembers it, and its name grant is spent. */
function settleConfirmedTag(
  { identity, signup, front }: Pick<DetectionDeps, "identity" | "signup" | "front">,
  record: PendingRegistrationRecord,
): void {
  if (!isIdentityRecord(identity.get().value, record)) return
  void bestEffort("unknown", front.rememberTag(record.tag))
  signup.clearGrant(record.tag)
}
