/**
 * The optimistic registration's detection over a session's stores: the resume machine's deps, one
 * tick, and what a confirmation owes. Detection needs no PXE, no unlock and no credential, only a
 * read-only account-service client and public RPC.
 */
import type { OxideEnvTuple } from "@obsidion/core/types"
import { OxideSipaIntent, readNameClaimLog } from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"
import type { IdentityView, WalletIdentity } from "../../engine/account/identity"
import type { NameClaimRecord, NameClaims } from "../../engine/account/nameClaims"
import type { QueryEntry } from "../../engine/runtime/query"
import type { PendingRegistrationRecord } from "../../engine/registration/registrationRecord"
import {
  currentRegistration,
  latestRegistration,
  registrationAt,
  type RegistrationStore,
} from "../../engine/registration/registrations"
import type { SipaDeposits } from "../../engine/deposits/sipaDeposits"
import type { ReadonlyStore } from "../../engine/store/store"
import {
  resumeOxideRegistration,
  type OxideResume,
  type OxideResumeDeps,
  type ResumeOptions,
} from "../../oxide/oxideRegistration"
import {
  createOxideL1Reader,
  createRegistrationDepositReader,
} from "../../oxide/oxideRegistrationDeps"
import { requireTupleField } from "../../oxide/oxideTupleField"
import { deploymentSipaRoute } from "../../oxide/sipaRoute"
import { matchWireNameHash } from "../services/wireDomain"
import { signedSchedule } from "./registrationAsk"
import type { RegistrationPage } from "./registrationDeps"
import {
  closeRegistration,
  isIdentityRecord,
  loadedRegistrations,
  type RegistrationScope,
} from "./registrationRecords"
import { scheduleSource } from "./registrationTerms"

/** Maps an on-chain nameHash back to a locally-known plaintext tag (adoption gate). */
export async function resolveLocalTag(
  nameHash: Hex,
  chain: { oxideTuple: QueryEntry<OxideEnvTuple> },
  identity: WalletIdentity | null,
): Promise<string | null> {
  if (!identity) return null
  const tuple = await chain.oxideTuple.read()
  const ensDomain = requireTupleField(tuple, "ensDomain")
  return matchWireNameHash(identity.handle, ensDomain, nameHash)
}

/** What a confirmation owes the signup: the name grant it claimed with is spent. */
export interface SignupGrants {
  grantToken(handle: string): string | undefined
  clearGrant(handle: string): void
}

/** What a confirmation owes the front beyond the identity. */
export interface ConfirmationHooks {
  /** Remembers a confirmed tag for the session's passkey, where the front keeps one. */
  rememberTag?(tag: string): void
  /** A confirmation's own side effects, such as the front's funnel event. */
  onConfirmed?(record: PendingRegistrationRecord): void
}

/** The resume machine's deps plus the L1 client a confirmed tick reuses for the NameClaim cache. */
export interface DetectionDeps extends OxideResumeDeps, ConfirmationHooks {
  publicClient: PublicClient
  nameClaims: Pick<NameClaims, "put">
  identity: ReadonlyStore<IdentityView>
  signup: Pick<SignupGrants, "clearGrant">
}

/** The session stores a detection tick reads and writes; a forced tick also owes broadcasts. */
export interface DetectionStores extends RegistrationScope {
  registrations: RegistrationStore
  sipaDeposits: Pick<SipaDeposits, "get" | "apply">
  nameClaims: Pick<NameClaims, "put">
  page: {
    chain: RegistrationPage["chain"]
    pace: OxideResumeDeps["pace"]
    registrationTurn: OxideResumeDeps["turn"]
  }
  oweRegistrationBroadcast?: OxideResumeDeps["oweBroadcast"]
  signup: SignupGrants
}

export async function buildDetectionDeps(
  session: DetectionStores,
  extras: ConfirmationHooks & Pick<OxideResumeDeps, "getSignDeps"> = {},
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
 * What a confirmation owes beyond settling the identity: the front's own side effects and the
 * NameClaim cache the first sponsored batch subscribes with. Both are best-effort — identity
 * settlement is authoritative, and a missing cache entry costs only a recovery log scan at
 * subscribe time.
 */
function applyConfirmedSideEffects(deps: DetectionDeps, record: PendingRegistrationRecord): void {
  deps.onConfirmed?.(record)
  void cacheNameClaimFromLog(deps.nameClaims, deps.publicClient, deps.env.registry, record).catch(
    warnCacheFailure,
  )
}

/** The subject of a cache write: which account to read the log from, and who to file it under. */
export interface ConfirmedClaimSubject {
  account: string
  tag: string
  l2Address: string
}

function warnCacheFailure(err: unknown): void {
  console.warn("[registrationDetection] NameClaim cache write failed:", err)
}

/**
 * Cache the `NameClaimed` entry the Registry actually holds, keyed by L2 account, and return the
 * record (null when the Registry logged nothing for the account). Never the domain signer's
 * response: a reissued signature carries a different nonce/deadline than the one on chain, and
 * the cache's whole contract is that every entry is the on-chain artifact.
 */
export async function cacheNameClaimFromLog(
  nameClaims: Pick<NameClaims, "put">,
  publicClient: PublicClient,
  registry: Address,
  subject: ConfirmedClaimSubject,
): Promise<NameClaimRecord | null> {
  const log = await readNameClaimLog(publicClient, registry, subject.account as Address)
  if (!log) return null
  const record: NameClaimRecord = {
    address: subject.l2Address,
    handle: subject.tag,
    nameHash: log.nameHash,
    signature: log.signature,
    nonce: log.nonce,
    deadline: log.deadline,
  }
  await nameClaims.put(record)
  return record
}

/** The tag is confirmed: the session's passkey remembers it, and its name grant is spent. */
function settleConfirmedTag(
  { identity, signup, rememberTag }: Pick<DetectionDeps, "identity" | "signup" | "rememberTag">,
  record: PendingRegistrationRecord,
): void {
  if (!isIdentityRecord(identity.get().value, record)) return
  rememberTag?.(record.tag)
  signup.clearGrant(record.tag)
}
