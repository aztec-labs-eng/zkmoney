import type { Pace } from "@obsidion/core/cadence"

import { type Address, type Hex, zeroAddress } from "viem"
import { buildR1InstallUserOp, type R1InstallGas } from "@obsidion/l1-contracts/r1_install.js"
import { computeUserOpHash } from "@obsidion/l1-contracts/entrypoint.js"
import type { AuthKeyEntry, R1PublicKeyArg } from "@obsidion/l1-contracts/account.js"
import type { R1InstallArg } from "@obsidion/l1-contracts/intent.js"
import type { UserRecordArg } from "@obsidion/l1-contracts/account_metadata_registry.js"
import {
  EMPTY_SIGNED_TERMS,
  backupKeyEntry,
  type BackupPasskeyAdd,
  type DomainAuthArg,
  type PasskeyFacts,
  type RecoveryEntry,
  type SignedTermsArg,
  type SipaDeployArgs,
} from "@obsidion/sdk"

import { composeWireNameHash } from "../core/services/wireDomain"
import {
  isTerminalRegistrationPhase,
  type PendingRegistrationBackup,
  type PendingRegistrationRecord,
  type RegistrationRoute,
  type RegistrationTerms,
} from "../engine/registration/registrationRecord"
import {
  currentRegistration,
  latestRegistration,
  type RegistrationEvent,
  type RegistrationStore,
} from "../engine/registration/registrations"
import { loadRecords } from "../engine/store/persistentStore"
import type { NameClaimResponse, SignedTermsResponse } from "@obsidion/core/types"
import type { AccountServiceClient } from "./accountServiceClient"
import {
  accountServiceRefusal,
  isClaimAttemptsExhausted,
  isNameBlocked,
  isNameReserved,
} from "./accountServiceClient"
import { deriveBootstrapKey, type FieldLike } from "./oxideAccountKeys"
import { credentialIdToMetadata } from "./oxideWebAuthn"
import { consentDigest } from "./oxideRegistrationData"
import { signAccountDigest, type AccountPasskey } from "./accountSignature"
import type { SipaOrigin } from "../engine/deposits/sipaDeposits"
import { WalletError, bestEffort, toFailure, type Failure } from "../engine/errors"
import type { Turn } from "../engine/store/turns"
import { logger } from "../utils/logger"
import { registrationRecoveryEntries } from "../engine/recovery/accountRecovery"

export interface OxideL1Reader {
  predictAccountAddress(factory: Address, bootstrap: Address): Promise<Address>
  getAccountNonce(entryPoint: Address, account: Address): Promise<bigint>
  readUserAddress(registry: Address, nameHash: Hex): Promise<Address>
  readNameOf(registry: Address, account: Address): Promise<Hex>
  readAccountMetadataRegistry(registry: Address): Promise<Address>
  readUserRecord(accountMetadataRegistry: Address, account: Address): Promise<UserRecordArg | null>
  readR1InstallGas(registrationSIPA: Address): Promise<R1InstallGas>
  getAuthKeys(account: Address): Promise<readonly AuthKeyEntry[]>
  readAuthKeys(account: Address, max: number): Promise<readonly AuthKeyEntry[]>
  readAuthKeysCounted(account: Address, max: number): Promise<BoundedAuthKeys>
  getCode(address: Address): Promise<Hex | undefined>
  readNamePortalRegistry(namePortal: Address): Promise<Address>
  readFactoryImplementation(accountFactory: Address): Promise<Address>
}

export interface BoundedAuthKeys {
  entries: readonly AuthKeyEntry[]
  authKeyCount: number
}

export type RegistrationL1Reads = Pick<
  OxideL1Reader,
  | "predictAccountAddress"
  | "readUserAddress"
  | "readNameOf"
  | "readAccountMetadataRegistry"
  | "readUserRecord"
  | "readR1InstallGas"
  | "getCode"
  | "readAuthKeys"
>

export type OxideAccountServiceRoutes = Pick<AccountServiceClient, "signDomain">

export interface OxideRegistrationEnv {
  registry: Address
  factory: Address
  ensDomain: string
  resolverOperator: Address
  rollupVersion: bigint
  l1ChainId: number
  feeToken: Address
  namePortalRecipient: Hex
  entryPoint?: Address
}

export interface RegistrationDerivationInput {
  owner: Address
  nameHash: Hex
  l2Address: Hex
  fee: bigint
  masterSecret: FieldLike
  sharedSecretSalt?: Hex
}

export interface RegistrationDerivation {
  sipaAddress: Address
  sipaArgs: SipaDeployArgs
  origin: SipaOrigin
  registrationData: Hex
  recordData: Hex
  registration: Hex
  stealthScalar: bigint
  recipient: Hex
  sharedSecretSalt: Hex
  recipientCommitment: Hex
}

export interface RegistrationSipaSeed {
  sipaAddress: Address
  messageSecret: Hex
  recipientHash: Hex
  origin: SipaOrigin
  recipientL2Address: Hex
  registrationFee: bigint
}

export type RegistrationSipaDeriver = (
  input: RegistrationDerivationInput,
) => Promise<RegistrationDerivation>

export interface RegistrationBroadcastPayload {
  sipaAddress: Address
  sipaArgs: SipaDeployArgs
  registrationData: Hex
  consentSig: Hex
  bootstrap: Address
  domainAuth: DomainAuthArg
  signedTerms: SignedTermsArg
  r1Install: R1InstallArg
  recipient: Hex
  sharedSecretSalt: Hex
  recovery: RecoveryEntry[]
}

export type RegistrationBroadcaster = (
  payload: RegistrationBroadcastPayload,
  attempt?: {
    operationId?: string
    onTxHash?: (txHash: string, tokens: readonly Address[]) => Promise<void>
  },
) => Promise<string>

export type OxideRegistrationStage = "derive" | "claim" | "broadcast"

const eqAddr = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

function pinnedPasskey(record: PendingRegistrationRecord): {
  r1Key: R1PublicKeyArg
  credentialId: string
} {
  if (!record.r1Key || !record.credentialId)
    throw new WalletError("invariant", "pending registration record lacks the passkey to install")
  return { r1Key: record.r1Key, credentialId: record.credentialId }
}

const ZERO_HASH_RE = /^0x0+$/

function retryDelayMs(err: unknown, floorMs: number): number {
  const asked = accountServiceRefusal(err)?.retryAfterSec
  return asked === undefined ? floorMs : Math.max(floorMs, Number(asked) * 1000)
}

export const RESUME_TRANSIENT_RETRY_MS = 30_000
const RESUME_DETECT_POLL_MS = 5_000

export const signedTermsStruct = (terms?: SignedTermsResponse): SignedTermsArg =>
  terms
    ? {
        fee: BigInt(terms.fee),
        minDeposit: BigInt(terms.minDeposit),
        nonce: BigInt(terms.nonce),
        deadline: BigInt(terms.deadline),
        signature: terms.signature,
      }
    : EMPTY_SIGNED_TERMS

function assemblePayload(
  derivation: RegistrationDerivation,
  claim: NameClaimResponse,
  consentSig: Hex,
  r1Install: R1InstallArg,
  bootstrap: Address,
  recovery: RecoveryEntry[],
): RegistrationBroadcastPayload {
  return {
    sipaAddress: derivation.sipaAddress,
    sipaArgs: derivation.sipaArgs,
    registrationData: derivation.registrationData,
    consentSig,
    bootstrap,
    domainAuth: {
      nonce: BigInt(claim.nonce),
      deadline: BigInt(claim.deadline),
      signature: claim.signature,
    },
    signedTerms: signedTermsStruct(claim.terms),
    r1Install,
    recipient: derivation.recipient,
    sharedSecretSalt: derivation.sharedSecretSalt,
    recovery,
  }
}

function requireEntryPoint(env: OxideRegistrationEnv): Address {
  if (!env.entryPoint || /^0x0+$/.test(env.entryPoint)) {
    throw new WalletError(
      "config.invalid",
      "oxide registration env lacks a non-zero EntryPoint — the sweep installs the passkey through it",
    )
  }
  return env.entryPoint
}

export async function buildRegistrationR1Install(
  masterSecret: FieldLike,
  owner: Address,
  env: OxideRegistrationEnv,
  l1: Pick<RegistrationL1Reads, "readR1InstallGas">,
  r1Key: R1PublicKeyArg,
  credentialId: string,
  registrationSIPA: Address,
  backup?: BackupPasskeyAdd,
): Promise<R1InstallArg> {
  const entryPoint = requireEntryPoint(env)
  const keys = [
    { key: r1Key, metadata: credentialIdToMetadata(credentialId) },
    ...(backup ? [backupKeyEntry(backup)] : []),
  ]
  const gas = await l1.readR1InstallGas(registrationSIPA)
  const op = buildR1InstallUserOp(owner, 0n, keys, gas)
  const userOpHash = computeUserOpHash(env.l1ChainId, entryPoint, op)
  const bootstrap = deriveBootstrapKey(masterSecret)
  const signature = await bootstrap.sign({ hash: userOpHash })
  return { keys, signature }
}

async function consentFor(
  masterSecret: FieldLike,
  account: Address,
  derivation: RegistrationDerivation,
  env: OxideRegistrationEnv,
  l1: RegistrationL1Reads,
  passkey?: AccountPasskey,
): Promise<Hex> {
  const metadata = await l1.readAccountMetadataRegistry(env.registry)
  return signAccountDigest({
    account,
    chainId: env.l1ChainId,
    hash: consentDigest(derivation.recordData, env.l1ChainId, metadata, derivation.sipaAddress),
    bootstrap: deriveBootstrapKey(masterSecret),
    reader: l1,
    passkey,
  })
}

async function recordHoldsL2Address(
  l1: Pick<RegistrationL1Reads, "readAccountMetadataRegistry" | "readUserRecord">,
  registry: Address,
  account: Address,
  l2Address: string,
): Promise<boolean> {
  const record = await l1.readUserRecord(await l1.readAccountMetadataRegistry(registry), account)
  return record !== null && eqAddr(record.l2Address, l2Address)
}

export type RegistrationRecords = Pick<RegistrationStore, "view" | "get" | "apply" | "start">

export type RegistrationClose = Extract<RegistrationEvent, { type: "closed" | "replaced" }>

export interface RegistrationDepositReader {
  readFunding(sipa: Address, token: Address): Promise<{ amount: bigint; txHash: Hex }[]>
  readBalance(sipa: Address, token: Address): Promise<bigint>
  readSweeps(sipa: Address): Promise<{ txHash: Hex }[]>
  floor(token: Address, account: string): Promise<bigint | null | undefined>
  scheduleFee(): Promise<bigint>
}

export interface OxideSignDeps {
  masterSecret: FieldLike
  accountService: OxideAccountServiceRoutes
  r1Key: R1PublicKeyArg
  passkey?: AccountPasskey
  credentialId: string
  nonDiscoverable(key: R1PublicKeyArg): boolean
  passkeyFacts(key: R1PublicKeyArg): PasskeyFacts | undefined
  l1: RegistrationL1Reads
  deriveRegistrationSipa: RegistrationSipaDeriver
  persistStealthScalar?: (scalar: bigint) => Promise<void>
  seedSipaDeposit?: (seed: RegistrationSipaSeed) => Promise<void>
  seededSipaSalt?: (sipaAddress: Address) => Promise<Hex | undefined>
}

export interface OxideRegistrationDeps {
  now: () => number
  tag: string
  env: OxideRegistrationEnv
  masterSecret: FieldLike
  l2Address: Hex
  accountService: OxideAccountServiceRoutes
  scheduleFee: () => Promise<bigint>
  r1Key: R1PublicKeyArg
  passkey?: AccountPasskey
  credentialId: string
  nonDiscoverable?: true
  passkeyFacts(key: R1PublicKeyArg): PasskeyFacts | undefined
  backup?: PendingRegistrationBackup
  seedSipaDeposit?: (seed: RegistrationSipaSeed) => Promise<void>
  l1: RegistrationL1Reads
  deriveRegistrationSipa: RegistrationSipaDeriver
  persistStealthScalar?: (scalar: bigint) => Promise<void>
  onStage?: (stage: OxideRegistrationStage) => void
}

export interface OxideRegistrationSessionDeps extends OxideRegistrationDeps {
  turn: OxideResumeDeps["turn"]
  registrations: RegistrationRecords
  resolveLocalTag?: (nameHash: Hex) => Promise<string | null>
  refundedEntry?: PendingRegistrationRecord["refundedEntry"]
  replaced?: PendingRegistrationRecord["replaced"]
  termsOf?: (claim: NameClaimResponse) => RegistrationTerms
  route?: RegistrationRoute
}

export interface OxideResumeDeps {
  now: () => number
  turn: Turn
  env: OxideRegistrationEnv
  l1: RegistrationL1Reads
  deposits: RegistrationDepositReader
  registrations: RegistrationRecords
  close: (record: PendingRegistrationRecord, event: RegistrationClose) => Promise<void>
  getSignDeps?: (record: PendingRegistrationRecord) => Promise<OxideSignDeps | null>
  oweBroadcast?: (
    record: PendingRegistrationRecord,
    owed?: { payload?: RegistrationBroadcastPayload; now?: boolean },
  ) => Promise<void>
  resolveLocalTag?: (nameHash: Hex) => Promise<string | null>
  sweepSent?: (sipa: Address, txHash: Hex) => Promise<void>
  pace: Pick<Pace, "gateMs">
}

export type NameTakenReason = "registered" | "reserved" | "blocked"

export type OxideSessionResult =
  | { status: "registered"; name: string; oxideAccount: Address }
  | {
      status: "awaiting_deposit"
      name: string
      oxideAccount: Address
      sipaAddress: Address
      depositToken: Address
      claim: NameClaimResponse
      terms?: SignedTermsResponse
      payload: RegistrationBroadcastPayload
      broadcastOwed: boolean
    }
  | { status: "taken"; reason: NameTakenReason }
  | { status: "already_registered"; name: string | null; nameHash: Hex; oxideAccount: Address }

export type OxideResumeOutcome =
  | "idle"
  | "pending"
  | "confirmed"
  | "taken"
  | "failed"
  | "needs_recovery"

export async function deriveRegistrationAddress(
  deps: Pick<OxideRegistrationDeps, "masterSecret" | "l2Address" | "deriveRegistrationSipa">,
  owner: Address,
  nameHash: Hex,
  fee: bigint,
  sharedSecretSalt?: Hex,
): Promise<{ derivation: RegistrationDerivation; seed: RegistrationSipaSeed }> {
  const derivation = await deps.deriveRegistrationSipa({
    owner,
    nameHash,
    l2Address: deps.l2Address,
    fee,
    masterSecret: deps.masterSecret,
    sharedSecretSalt,
  })
  return {
    derivation,
    seed: {
      sipaAddress: derivation.sipaAddress,
      messageSecret: derivation.sharedSecretSalt,
      recipientHash: derivation.recipientCommitment,
      origin: derivation.origin,
      recipientL2Address: deps.l2Address,
      registrationFee: fee,
    },
  }
}

export function startOxideRegistrationSession(
  deps: OxideRegistrationSessionDeps,
): Promise<OxideSessionResult> {
  return deps.turn(() => sessionBody(deps))
}

async function sessionBody(deps: OxideRegistrationSessionDeps): Promise<OxideSessionResult> {
  const { env, l1, accountService, registrations } = deps
  const name = `${deps.tag}.${env.ensDomain}`
  const t0 = deps.now()

  const bootstrap = deriveBootstrapKey(deps.masterSecret)
  const nameHash = composeWireNameHash(deps.tag, env.ensDomain)
  const [oxideAccount, existing] = await Promise.all([
    l1.predictAccountAddress(env.factory, bootstrap.address as Address),
    l1.readUserAddress(env.registry, nameHash),
  ])
  logger.info("[oxideRegistration] session start:", name, "as", oxideAccount)

  if (eqAddr(existing, oxideAccount)) {
    const open = latestRegistration(await loadRecords(registrations.view), oxideAccount)
    if (open && !isTerminalRegistrationPhase(open.phase))
      await registrations.apply(open.sipaAddress, { type: "closed", outcome: "confirmed" })
    return { status: "registered", name, oxideAccount }
  }
  if (existing !== zeroAddress) {
    return { status: "taken", reason: "registered" }
  }

  const heldName = await l1.readNameOf(env.registry, oxideAccount)
  if (!ZERO_HASH_RE.test(heldName) && heldName.toLowerCase() !== nameHash.toLowerCase()) {
    const localTag = (await deps.resolveLocalTag?.(heldName)) ?? null
    const adoptable =
      localTag !== null &&
      (await recordHoldsL2Address(l1, env.registry, oxideAccount, deps.l2Address))
    return {
      status: "already_registered",
      name: adoptable ? `${localTag}.${env.ensDomain}` : null,
      nameHash: heldName,
      oxideAccount,
    }
  }

  const backupKey = deps.backup?.pubkey
  const backupSigns =
    backupKey !== undefined &&
    eqAddr(backupKey.qx, deps.r1Key.qx) &&
    eqAddr(backupKey.qy, deps.r1Key.qy)
  const reentries = backupSigns
    ? (await loadRecords(registrations.view)).filter(
        (r) =>
          eqAddr(r.account, oxideAccount) &&
          eqAddr(r.nameHash, nameHash) &&
          !isTerminalRegistrationPhase(r.phase),
      )
    : []
  if (backupSigns && reentries.length === 0) throw new WalletError("account.firstPasskeyRequired")

  deps.onStage?.("claim")
  const tClaim = deps.now()
  let claim: NameClaimResponse
  try {
    claim = await accountService.signDomain({ nameHash, userAddress: oxideAccount })
  } catch (err) {
    if (isNameReserved(err) || isNameBlocked(err)) {
      return { status: "taken", reason: isNameBlocked(err) ? "blocked" : "reserved" }
    }
    throw err
  }
  logger.info("[oxideRegistration] NameClaim signed", `${deps.now() - tClaim}ms`)
  const fee = claim.terms ? BigInt(claim.terms.fee) : await deps.scheduleFee()

  deps.onStage?.("derive")
  const { derivation, seed } = await deriveRegistrationAddress(deps, oxideAccount, nameHash, fee)

  if (backupSigns && !reentries.some((r) => eqAddr(r.sipaAddress, derivation.sipaAddress)))
    throw new WalletError("account.firstPasskeyRequired")

  await deps.seedSipaDeposit?.(seed)

  const started = await registrations.start({
    type: "started",
    record: {
      account: oxideAccount,
      tag: deps.tag,
      nameHash,
      l2Address: deps.l2Address,
      r1Key: { qx: deps.r1Key.qx, qy: deps.r1Key.qy },
      credentialId: deps.credentialId,
      ...(deps.nonDiscoverable ? { nonDiscoverable: true } : {}),
      ...(deps.backup ? { backup: deps.backup } : {}),
      l1ChainId: env.l1ChainId,
      sipaAddress: derivation.sipaAddress,
      fee: fee.toString(),
      depositToken: env.feeToken,
      ...(deps.refundedEntry ? { refundedEntry: deps.refundedEntry } : {}),
      ...(deps.replaced ? { replaced: deps.replaced } : {}),
    },
    ...(deps.termsOf ? { terms: deps.termsOf(claim) } : {}),
    ...(deps.route ? { route: deps.route } : {}),
  })
  const pinned = pinnedPasskey(started)
  if (deps.persistStealthScalar)
    await bestEffort("unknown", deps.persistStealthScalar(derivation.stealthScalar))

  const consentSig = await consentFor(
    deps.masterSecret,
    oxideAccount,
    derivation,
    env,
    l1,
    deps.passkey,
  )
  const r1Install = await buildRegistrationR1Install(
    deps.masterSecret,
    oxideAccount,
    env,
    l1,
    pinned.r1Key,
    pinned.credentialId,
    derivation.sipaArgs.implementation,
    started.backup,
  )
  const recovery = await registrationRecoveryEntries({
    masterSecret: deps.masterSecret,
    record: started,
    env,
    keys: r1Install.keys,
    facts: deps.passkeyFacts,
    salt: derivation.sharedSecretSalt,
  })
  const payload = assemblePayload(
    derivation,
    claim,
    consentSig,
    r1Install,
    bootstrap.address,
    recovery,
  )

  const broadcastOwed = deps.replaced?.broadcastSpent !== true
  logger.info(
    "[oxideRegistration] awaiting deposit at",
    derivation.sipaAddress,
    `(session ${deps.now() - t0}ms)`,
  )
  return {
    status: "awaiting_deposit",
    name,
    oxideAccount,
    sipaAddress: derivation.sipaAddress,
    depositToken: env.feeToken,
    claim,
    terms: claim.terms,
    payload,
    broadcastOwed,
  }
}

export interface ResumeOptions {
  force?: boolean
  expectedRecord?: { account: string; nameHash: string }
}

export interface OxideResume {
  outcome: OxideResumeOutcome
  nextMs: number
}

export function resumeOxideRegistration(
  deps: OxideResumeDeps,
  opts: ResumeOptions = {},
): Promise<OxideResume> {
  return deps.turn(() => resumeTick(deps, opts))
}

const settled = (outcome: OxideResumeOutcome): OxideResume => ({ outcome, nextMs: 0 })

async function resumeTick(deps: OxideResumeDeps, opts: ResumeOptions): Promise<OxideResume> {
  const records = await loadRecords(deps.registrations.view)
  const record = opts.expectedRecord
    ? latestRegistration(records, opts.expectedRecord.account)
    : currentRegistration(records)
  if (!record) return settled(opts.expectedRecord ? "pending" : "idle")
  if (isTerminalRegistrationPhase(record.phase)) return settled("idle")
  const t0 = deps.now()
  const resume = await resumeTickBody(deps, opts, record)
  logger.info(
    "[oxideRegistration] resume tick:",
    resume.outcome,
    "for",
    record.account,
    `phase=${record.phase} ${deps.now() - t0}ms`,
  )
  return resume
}

async function resumeTickBody(
  deps: OxideResumeDeps,
  opts: ResumeOptions,
  record: PendingRegistrationRecord,
): Promise<OxideResume> {
  const { env, l1, deposits, registrations } = deps
  if (
    opts.expectedRecord &&
    (record.account.toLowerCase() !== opts.expectedRecord.account.toLowerCase() ||
      record.nameHash.toLowerCase() !== opts.expectedRecord.nameHash.toLowerCase())
  ) {
    return settled("pending")
  }

  const account = record.account as Address
  const nameHash = record.nameHash as Hex
  const sipa = record.sipaAddress as Address
  const backoff = (ms: number): OxideResume => ({ outcome: "pending", nextMs: ms })
  const closed = async (
    outcome: OxideResumeOutcome,
    event: RegistrationClose,
  ): Promise<OxideResume> => {
    await deps.close(record, event)
    return settled(outcome)
  }

  const owner = await l1.readUserAddress(env.registry, nameHash)
  if (eqAddr(owner, account)) return closed("confirmed", { type: "closed", outcome: "confirmed" })
  if (owner !== zeroAddress) return closed("taken", { type: "closed", outcome: "taken" })

  const heldName = await l1.readNameOf(env.registry, account)
  if (!ZERO_HASH_RE.test(heldName) && heldName.toLowerCase() !== nameHash.toLowerCase()) {
    const localTag = (await deps.resolveLocalTag?.(heldName)) ?? null
    if (
      localTag !== null &&
      (await recordHoldsL2Address(l1, env.registry, account, record.l2Address))
    ) {
      return closed("confirmed", {
        type: "closed",
        outcome: "confirmed",
        tag: localTag,
        nameHash: heldName,
      })
    }
    return closed("needs_recovery", { type: "closed", outcome: "recovery", nameHash: heldName })
  }

  const depositToken = record.depositToken as Address
  const [balance, sweeps, floor] = await Promise.all([
    bestEffort("unknown", deposits.readBalance(sipa, depositToken)),
    deposits.readSweeps(sipa),
    bestEffort("unknown", deposits.floor(depositToken, record.account)),
  ])
  const funded =
    balance === undefined || floor === undefined
      ? undefined
      : floor !== null && balance > 0n && balance >= floor
  const unreadDeposit = balance === undefined || floor === undefined
  const swept = sweeps.length > 0

  if (swept && record.sweptAt === undefined) {
    await registrations.apply(sipa, { type: "swept", txHash: sweeps[0].txHash })
    if (deps.sweepSent) await bestEffort("unknown", deps.sweepSent(sipa, sweeps[0].txHash))
    return backoff(deps.pace.gateMs(RESUME_DETECT_POLL_MS))
  }
  if (funded === true && record.fundedAt === undefined) {
    const funding = (await bestEffort("unknown", deposits.readFunding(sipa, depositToken))) ?? []
    await registrations.apply(sipa, { type: "funded", fundingTxHash: funding[0]?.txHash })
  }
  const deadline = record.terms?.deadline ?? 0
  if (funded === false && !swept && deadline > 0 && deps.now() > deadline * 1000)
    await registrations.apply(sipa, { type: "lapsed" })

  const spent = record.replaced?.broadcastSpent === true
  const sweptBefore = record.sweptAt !== undefined || record.sweepTxHash !== undefined
  if (swept || sweptBefore || (spent && !opts.force))
    return backoff(deps.pace.gateMs(RESUME_DETECT_POLL_MS))
  if (!opts.force || (!spent && record.broadcast))
    return backoff(
      unreadDeposit ? RESUME_TRANSIENT_RETRY_MS : deps.pace.gateMs(RESUME_DETECT_POLL_MS),
    )
  const signDeps = deps.getSignDeps
    ? (await bestEffort("unknown", deps.getSignDeps(record))) ?? null
    : null
  if (!signDeps) {
    if (!spent && deps.oweBroadcast)
      await bestEffort("deposit.broadcastFailed", deps.oweBroadcast(record, { now: true }))
    return backoff(RESUME_TRANSIENT_RETRY_MS)
  }
  const rebuilt = await rebuildBody(deps, record, signDeps)
  if (rebuilt.kind === "closed") return settled(rebuilt.outcome)
  if (rebuilt.kind === "payload") {
    if (deps.oweBroadcast)
      await bestEffort(
        "deposit.broadcastFailed",
        deps.oweBroadcast(record, { payload: rebuilt.payload, now: true }),
      )
  }
  return backoff(rebuilt.kind === "wait" ? rebuilt.ms : deps.pace.gateMs(RESUME_DETECT_POLL_MS))
}

export type RegistrationRebuild =
  | { kind: "payload"; payload: RegistrationBroadcastPayload }
  | { kind: "spent" }
  | { kind: "wait"; ms: number }
  | { kind: "closed"; outcome: "failed" | "taken" }

export async function deriveRecordedRegistrationSipa(
  derive: RegistrationSipaDeriver,
  input: RegistrationDerivationInput,
  sipaAddress: Address,
  seededSalt?: (sipaAddress: Address) => Promise<Hex | undefined>,
): Promise<RegistrationDerivation> {
  const derivation = await derive(input)
  if (eqAddr(derivation.sipaAddress, sipaAddress)) return derivation
  const salt = seededSalt && (await bestEffort("unknown", seededSalt(sipaAddress)))
  if (!salt) return derivation
  const replayed = await derive({ ...input, sharedSecretSalt: salt })
  return eqAddr(replayed.sipaAddress, sipaAddress) ? replayed : derivation
}

export function rebuildRegistrationBroadcast(
  deps: Pick<OxideResumeDeps, "env" | "l1" | "deposits" | "registrations" | "close" | "turn">,
  record: PendingRegistrationRecord,
  signDeps: OxideSignDeps,
): Promise<RegistrationRebuild> {
  return deps.turn(async () => {
    const current = await deps.registrations.get(record.sipaAddress)
    if (!current || isTerminalRegistrationPhase(current.phase))
      return { kind: "closed", outcome: "failed" } satisfies RegistrationRebuild
    return rebuildBody(deps, current, signDeps)
  })
}

async function rebuildBody(
  deps: Pick<OxideResumeDeps, "env" | "l1" | "deposits" | "registrations" | "close">,
  record: PendingRegistrationRecord,
  signDeps: OxideSignDeps,
): Promise<RegistrationRebuild> {
  const { env, l1, deposits, registrations } = deps
  const sipa = record.sipaAddress as Address
  const account = record.account as Address
  const nameHash = record.nameHash as Hex
  const wait = (ms: number, failure: Failure): RegistrationRebuild => {
    console.warn(`[${failure.code}]`, failure)
    return { kind: "wait", ms }
  }

  const bootstrap = deriveBootstrapKey(signDeps.masterSecret)
  const predicted = await l1.predictAccountAddress(env.factory, bootstrap.address as Address)
  if (!eqAddr(predicted, account))
    return wait(RESUME_TRANSIENT_RETRY_MS, { code: "account.changed" })

  await registrations.apply(sipa, { type: "retried" })

  const committedFee = BigInt(record.fee)
  const derivation = await deriveRecordedRegistrationSipa(
    signDeps.deriveRegistrationSipa,
    {
      owner: account,
      nameHash,
      l2Address: record.l2Address,
      fee: committedFee,
      masterSecret: signDeps.masterSecret,
    },
    record.sipaAddress as Address,
    signDeps.seededSipaSalt,
  )
  if (!eqAddr(derivation.sipaAddress, record.sipaAddress)) {
    const custodial =
      record.fundedAt !== undefined ||
      record.sweptAt !== undefined ||
      record.fundingTxHash !== undefined
    if (custodial) {
      await registrations.apply(sipa, { type: "derived", lands: false })
      return wait(RESUME_TRANSIENT_RETRY_MS, { code: "registration.addressRetired" })
    }
    const held = await bestEffort(
      "unknown",
      deposits.readBalance(record.sipaAddress as Address, env.feeToken as Address),
    )
    if (held === undefined || held > 0n)
      return wait(RESUME_TRANSIENT_RETRY_MS, { code: "registration.addressRetired" })
    await deps.close(record, { type: "replaced" })
    return { kind: "closed", outcome: "failed" }
  }
  await registrations.apply(sipa, { type: "derived", lands: true })
  if (signDeps.seedSipaDeposit)
    await bestEffort(
      "unknown",
      signDeps.seedSipaDeposit({
        sipaAddress: derivation.sipaAddress,
        messageSecret: derivation.sharedSecretSalt,
        recipientHash: derivation.recipientCommitment,
        origin: derivation.origin,
        recipientL2Address: record.l2Address,
        registrationFee: committedFee,
      }),
    )

  let claim: NameClaimResponse
  try {
    claim = await signDeps.accountService.signDomain({ nameHash, userAddress: account })
  } catch (err) {
    if (isClaimAttemptsExhausted(err)) {
      await deps.close(record, { type: "closed", outcome: "failed" })
      return { kind: "closed", outcome: "failed" }
    }
    if (isNameReserved(err) || isNameBlocked(err)) {
      await deps.close(record, { type: "closed", outcome: "taken" })
      return { kind: "closed", outcome: "taken" }
    }
    return wait(
      retryDelayMs(err, RESUME_TRANSIENT_RETRY_MS),
      toFailure(err, "accountService.refused"),
    )
  }

  const quotedFee = claim.terms ? BigInt(claim.terms.fee) : await deposits.scheduleFee()
  if (quotedFee !== committedFee)
    return wait(RESUME_TRANSIENT_RETRY_MS, {
      code: "registration.priceCommitted",
      detail: `committed ${committedFee}, quoted ${quotedFee}`,
    })
  if (record.replaced?.broadcastSpent === true) return { kind: "spent" }

  const pinned = pinnedPasskey(record)
  const consentSig = await consentFor(
    signDeps.masterSecret,
    account,
    derivation,
    env,
    l1,
    signDeps.passkey,
  )
  const r1Install = await buildRegistrationR1Install(
    signDeps.masterSecret,
    account,
    env,
    signDeps.l1,
    pinned.r1Key,
    pinned.credentialId,
    derivation.sipaArgs.implementation,
    record.backup,
  )
  if (signDeps.persistStealthScalar)
    await bestEffort("unknown", signDeps.persistStealthScalar(derivation.stealthScalar))
  const listed = (key: R1PublicKeyArg | undefined) => !!key && signDeps.nonDiscoverable(key)
  const recovery = await registrationRecoveryEntries({
    masterSecret: signDeps.masterSecret,
    record: {
      ...record,
      ...(listed(record.r1Key) && { nonDiscoverable: true }),
      ...(record.backup &&
        listed(record.backup.pubkey) && { backup: { ...record.backup, nonDiscoverable: true } }),
    },
    env,
    keys: r1Install.keys,
    facts: signDeps.passkeyFacts,
    salt: derivation.sharedSecretSalt,
  })
  return {
    kind: "payload",
    payload: assemblePayload(derivation, claim, consentSig, r1Install, bootstrap.address, recovery),
  }
}
