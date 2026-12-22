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

export interface DetectionFront {
  rememberTag(tag: string): Promise<void>
  tagClaimed(custodyToConfirmedMs: number): void
}

export interface DetectionDeps extends OxideResumeDeps {
  publicClient: PublicClient
  nameClaims: NameClaimCache
  identity: Session["identity"]
  signup: DetectionStores["signup"]
  now: () => number
  front: DetectionFront
}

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
      registrationController: await scheduleSource(session.page, publicClient as never),
      store: sipaDeposits,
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
    ...extras,
  }
}

export async function runDetectionTick(
  deps: DetectionDeps,
  opts: ResumeOptions = {},
): Promise<OxideResume> {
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

function applyConfirmedSideEffects(deps: DetectionDeps, record: PendingRegistrationRecord): void {
  if (record.fundedAt !== undefined) deps.front.tagClaimed(deps.now() - record.fundedAt)
  void bestEffort(
    "registration.nameClaimUncached",
    cacheNameClaimFromLog(deps.nameClaims, deps.publicClient, deps.env.registry, record),
  )
}

function settleConfirmedTag(
  { identity, signup, front }: Pick<DetectionDeps, "identity" | "signup" | "front">,
  record: PendingRegistrationRecord,
): void {
  if (!isIdentityRecord(identity.get().value, record)) return
  void bestEffort("unknown", front.rememberTag(record.tag))
  signup.clearGrant(record.tag)
}
