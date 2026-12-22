import { WalletError } from "@obsidion/core/errors"
import type { PrfSlot } from "@obsidion/core/types"
import type { PasskeyFacts } from "@obsidion/sdk"
import {
  collectingDeriver,
  pubkeyHexFrom,
  type AccountEvent,
  type AccountRecord,
  type AnchoredKey,
  type RecoveredCandidates,
  type Session,
  type SignInDeps as EngineSignIn,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { gateCancelled, type AttemptGate } from "./ceremonyGate"

const sessionChanged = () =>
  new WalletError("account.sessionChanged", "the session changed while the passkey prompt was open")

type Fr = AnchoredKey["msk"]
type ObsidionWallet = Parameters<EngineSignIn["auth"]>[0]
type ObsidionAccount = NonNullable<EngineSignIn["handoff"]>
type AuthProvider = NonNullable<
  Awaited<ReturnType<ReturnType<EngineSignIn["auth"]>["getAuthProvider"]>>
>

export interface AdoptedKey {
  credentialId: string
  pubkey: string
  authProvider: AuthProvider
  passkeys?: readonly string[]
  backup?: { account: string; envelope: string }
  transports?: readonly string[]
  staleSet?: readonly string[]
  expectedAddress?: string
  facts?: PasskeyFacts
}

export type RecoveredKey = AdoptedKey & RecoveredCandidates
export type UnsettledKey<R extends RecoveredKey = RecoveredKey> = RecoveredCandidates & {
  settle(pubkey?: string, attempt?: AbortSignal, passkeys?: readonly string[]): Promise<R>
}

const isUnsettled = <R extends RecoveredKey>(
  result: R | UnsettledKey<R>,
): result is UnsettledKey<R> => typeof result === "object" && result !== null && "settle" in result

export interface RecoveryRecord {
  credentialId: string
  l2Address: string
  pubkey: string
  prfSlot?: PrfSlot
  isMskRoot: boolean
  backup?: { account: string; envelope: string }
  passkeySet: readonly string[]
  authenticatorType: "platform" | "security-key"
  transports?: readonly string[]
  prfAaguid?: string
  securityKey?: true
  backupEligible?: boolean
}

export const recordedFacts = (
  facts: PasskeyFacts | undefined,
): Pick<RecoveryRecord, "authenticatorType" | "prfAaguid" | "securityKey" | "backupEligible"> => ({
  authenticatorType: facts?.securityKey ? "security-key" : "platform",
  ...(facts?.aaguid && { prfAaguid: facts.aaguid }),
  ...(facts?.securityKey && { securityKey: true }),
  ...(facts?.backupEligible !== undefined && { backupEligible: facts.backupEligible }),
})

export interface AdoptionAuth {
  recordRecoveryMetadata(record: RecoveryRecord, stillOwns?: () => boolean): Promise<void>
  sessionAddress(): Promise<string | undefined>
  markRecordsStale(): void
  sessionHeld(generation: number): boolean
}

export type AccountsOf = () => Pick<AccountRecord, "apply">

export type AdoptedSession = Pick<Session, "accountRecord"> & {
  sessionLock<T>(run: () => Promise<T>): Promise<T>
}

export interface SignInScope {
  auth: AdoptionAuth
  page: { platform: Pick<WalletPlatform, "errors" | "telemetry"> }
}

export interface SignInDeps<
  S extends AdoptedSession = AdoptedSession,
  Scope extends SignInScope = SignInScope,
> {
  session: Scope
  accounts: AccountsOf
  commit(
    scope: Scope,
    input: { secretKey: Fr; authProvider: AuthProvider },
    stillOwns: () => boolean,
  ): Promise<{ generation: number; session: S } | false>
  handOff(session: S, account: ObsidionAccount): S
}

export const pageReloads = (
  session: Parameters<WalletPlatform["session"]["stillCommitted"]>[0] & {
    auth: { recordsStale(): boolean }
    device: Parameters<WalletPlatform["session"]["servesAnotherAccount"]>[0]
    page: { platform: Pick<WalletPlatform, "session"> }
  },
) =>
  session.auth.recordsStale() ||
  session.page.platform.session.servesAnotherAccount(session.device) ||
  (session.namespace.id !== null && !session.page.platform.session.stillCommitted(session))

export const recoveryRecord = (
  recovered: Pick<
    AdoptedKey,
    "credentialId" | "pubkey" | "passkeys" | "backup" | "transports" | "facts"
  >,
  derived: string,
  slot: PrfSlot,
): RecoveryRecord => ({
  credentialId: recovered.credentialId,
  l2Address: derived,
  pubkey: recovered.pubkey,
  prfSlot: slot,
  isMskRoot: recovered.backup === undefined,
  ...(recovered.backup ? { backup: recovered.backup } : {}),
  passkeySet: recovered.passkeys ?? [recovered.pubkey],
  ...recordedFacts(recovered.facts),
  transports: recovered.transports,
})

export const accountSaved = (
  account: ObsidionAccount,
  credentialId: string,
  pubkey: string,
): Extract<AccountEvent, { type: "saved" }> => ({
  type: "saved",
  completeAddress: account.getCompleteAddress().toString(),
  signer: { credentialId, pubkey, authenticatorType: "platform" },
})

async function persistAccount(
  accounts: AccountsOf,
  account: ObsidionAccount,
  credentialId: string,
  pubkey: string,
) {
  await accounts().apply(accountSaved(account, credentialId, pubkey))
}

export async function adoptRecoveredAccount<S extends AdoptedSession, Scope extends SignInScope>(
  wallet: ObsidionWallet,
  signIn: SignInDeps<S, Scope>,
  recovered: AdoptedKey,
  msk: Fr,
  slot: PrfSlot,
  derived: string,
  attempt: AbortSignal,
  beforeCommit?: () => Promise<void>,
  stillOwns?: () => boolean,
): Promise<{ account: ObsidionAccount; held: () => boolean; session: S }> {
  const start = signIn.session
  const { auth } = start
  const { platform } = start.page
  const owns = () => !attempt.aborted && (stillOwns === undefined || stillOwns())
  const ended = () => !owns()
  if (ended()) throw gateCancelled()
  const writeRecord = (stillOwns?: () => boolean) =>
    auth.recordRecoveryMetadata(recoveryRecord(recovered, derived, slot), stillOwns)
  const staleRecord = recovered.staleSet !== undefined
  if (!staleRecord) {
    await writeRecord(owns)
    if (ended()) throw gateCancelled()
  }
  await beforeCommit?.()
  if (ended()) throw gateCancelled()
  const before = await auth.sessionAddress()
  const input = { secretKey: msk, authProvider: recovered.authProvider }
  const committed = await signIn.commit(start, input, owns)
  if (committed === false) throw gateCancelled()
  const { generation, session } = committed
  platform.telemetry.keyCommitted(recovered)
  const from = before ?? recovered.expectedAddress
  if (from !== undefined && from.toLowerCase() !== derived.toLowerCase()) auth.markRecordsStale()
  const held = () => auth.sessionHeld(generation)
  try {
    await session.sessionLock(async () => {
      if (!held()) throw sessionChanged()
      if (staleRecord) await writeRecord(held)
      if (!held()) throw sessionChanged()
    })
    const account = await wallet.createObsidionAccount(msk, recovered.authProvider)
    await session.sessionLock(async () => {
      if (!held()) throw sessionChanged()
      await persistAccount(signIn.accounts, account, recovered.credentialId, recovered.pubkey)
      if (!held()) throw sessionChanged()
    })
    const failed = session.accountRecord?.view.get().failed
    return { account, held, session: failed ? signIn.handOff(session, account) : session }
  } catch (err) {
    throw markCommitted(err)
  }
}

export const isCommittedFailure = (err: unknown): boolean =>
  typeof err === "object" && err !== null && (err as { committed?: boolean }).committed === true

export const markCommitted = (err: unknown): unknown =>
  typeof err === "object" && err !== null ? Object.assign(err, { committed: true }) : err

export const deriveAddressWith =
  (wallet: ObsidionWallet, passkeys: readonly string[]) => async (msk: Fr) =>
    (await wallet.deriveAccountAddress(msk, passkeys)).toString()

export const keySetOf = (recovered: Pick<AdoptedKey, "passkeys" | "pubkey">): readonly string[] =>
  recovered.passkeys ?? [recovered.pubkey]

export interface PasskeyHints {
  credentialId?: string
  discover?: boolean
  chooser?: boolean
}

export type CeremonyRequest = {
  account?: object
  credentialId?: string
  credentialIds?: readonly string[]
  chosen?: boolean
  discover?: boolean
  chooser?: boolean
  phone?: boolean
}

export type KeySource<R extends RecoveredKey = RecoveredKey> =
  | { kind: "cache"; result: R }
  | { kind: "ceremony-required"; request: CeremonyRequest }

export interface CeremonyAuth<
  R extends RecoveredKey = RecoveredKey,
  B extends R | UnsettledKey<R> = R | UnsettledKey<R>,
  O = never,
> {
  recoverFromCache(options?: { restore?: boolean }): Promise<R | undefined>
  beginRecovery(request: {
    credentialId?: string
    credentialIds?: readonly string[]
    discover?: boolean
    chosen?: boolean
    signal?: AbortSignal
    own?: O
    phone?: boolean
  }): Promise<B>
  adoptAccountPasskey(
    hint: object & { signal?: AbortSignal; own?: unknown; phone?: boolean },
  ): Promise<R>
}

export async function resolveKeySource<R extends RecoveredKey>(
  auth: { recoverFromCache(options?: { restore?: boolean }): Promise<R | undefined> },
  hints?: CeremonyRequest,
  options?: { restore?: boolean },
): Promise<KeySource<R>> {
  const request: CeremonyRequest = { ...hints }
  if (request.chooser || request.phone || request.account) {
    return { kind: "ceremony-required", request }
  }
  const cached = await auth.recoverFromCache(
    options?.restore === false ? { restore: false } : undefined,
  )
  if (cached && heldKeyAnswers(cached, request)) return { kind: "cache", result: cached }
  return { kind: "ceremony-required", request }
}

function heldKeyAnswers(cached: RecoveredKey, request: CeremonyRequest): boolean {
  if (request.credentialIds) return request.credentialIds.includes(cached.credentialId)
  return !request.credentialId || cached.credentialId === request.credentialId
}

async function ceremonyFor<R extends RecoveredKey, B extends R | UnsettledKey<R>, O>(
  auth: CeremonyAuth<R, B, O>,
  request: CeremonyRequest,
  signal: AbortSignal | undefined,
  own?: O,
): Promise<R | B> {
  const cancel = {
    ...(signal ? { signal } : {}),
    ...(own ? { own } : {}),
    ...(request.phone ? { phone: true } : {}),
  }
  if (request.discover) return auth.beginRecovery({ discover: true, ...cancel })
  return request.account
    ? await auth.adoptAccountPasskey({ ...request.account, ...cancel })
    : await auth.beginRecovery({
        credentialId: request.credentialId,
        ...(request.credentialIds ? { credentialIds: request.credentialIds } : {}),
        ...(request.chosen ? { chosen: true } : {}),
        ...cancel,
      })
}

export const attemptFrom = (signal: AbortSignal | undefined): AbortSignal =>
  signal ?? new AbortController().signal

export async function ceremonyPath<R extends RecoveredKey, B extends R | UnsettledKey<R>, O>(
  auth: CeremonyAuth<R, B, O>,
  request: CeremonyRequest,
  gate: AttemptGate,
  cancel?: AbortSignal,
  own?: O,
) {
  if (cancel?.aborted) throw gateCancelled()
  const { signal } = await gate()
  if (cancel?.aborted) throw gateCancelled()
  const attempt = attemptFrom(signal)
  try {
    return { recovered: await ceremonyFor(auth, request, signal, own), attempt }
  } catch (err) {
    throwIfCancelled(attempt)
    throw err
  }
}

async function keyMaterial<R extends RecoveredKey, B extends R | UnsettledKey<R>, O>(
  auth: CeremonyAuth<R, B, O>,
  hints: CeremonyRequest | undefined,
  gate: AttemptGate,
  cancel?: AbortSignal,
  own?: O,
): Promise<{ recovered: R | B; attempt?: AbortSignal }> {
  const source = await resolveKeySource(auth, hints)
  if (source.kind !== "ceremony-required") return { recovered: source.result, attempt: cancel }
  return ceremonyPath(auth, source.request, gate, cancel, own)
}

const throwIfCancelled = (attempt: AbortSignal) => {
  if (attempt.aborted) throw gateCancelled()
}

export interface InstalledKey {
  pubkeyHex: string
  passkeys: readonly string[]
}

export async function settleRecovery<R extends RecoveredKey>(
  recovered: R | UnsettledKey<R>,
  gate: AttemptGate,
  attempt: AbortSignal = attemptFrom(undefined),
  installed?: InstalledKey,
): Promise<R> {
  if (!isUnsettled(recovered)) return recovered
  throwIfCancelled(attempt)
  if (installed) return recovered.settle(installed.pubkeyHex, undefined, installed.passkeys)
  await gate({ again: attempt })
  throwIfCancelled(attempt)
  let settled: R
  try {
    settled = await recovered.settle(undefined, attempt)
  } catch (err) {
    throwIfCancelled(attempt)
    throw err
  }
  throwIfCancelled(attempt)
  return settled
}

export interface AccountKeys {
  account: ObsidionAccount
  secretKey: Fr
  authProvider: AuthProvider
  pubkeyHex: string
}

async function keysFor(
  account: ObsidionAccount,
  recovered: Pick<AdoptedKey, "authProvider">,
  secretKey: Fr,
  active?: () => boolean,
): Promise<AccountKeys> {
  if (active && !active()) throw gateCancelled()
  const [x, y] = await recovered.authProvider.getPubkeys()
  if (active && !active()) throw gateCancelled()
  return {
    account,
    secretKey,
    authProvider: recovered.authProvider,
    pubkeyHex: pubkeyHexFrom(x, y),
  }
}

async function candidateDeriving(
  recovered: RecoveredCandidates,
  address: string,
  deriveAddress: (msk: Fr) => Promise<string>,
): Promise<{ msk: Fr; slot: PrfSlot } | undefined> {
  const wanted = address.toLowerCase()
  for (const slot of ["first", "second"] as const) {
    const msk = recovered.candidates[slot]
    if (msk && (await deriveAddress(msk)).toLowerCase() === wanted) return { msk, slot }
  }
  return undefined
}

export async function reusePasskeyAccount<
  S extends AdoptedSession,
  Scope extends SignInScope & { auth: CeremonyAuth<RecoveredKey, RecoveredKey | UnsettledKey, O> },
  O = never,
>(
  wallet: ObsidionWallet,
  signIn: SignInDeps<S, Scope>,
  expectedL2Address: string,
  hints: PasskeyHints | undefined,
  gate: AttemptGate,
  signal?: AbortSignal,
  own?: O,
): Promise<AccountKeys> {
  const { platform } = signIn.session.page
  const { recovered, attempt } = await keyMaterial(signIn.session.auth, hints, gate, signal, own)
  const owns = () => !attempt?.aborted && !signal?.aborted
  const settled = await settleRecovery(recovered, gate, attempt)
  if (!owns()) throw gateCancelled()
  const deriver = collectingDeriver(deriveAddressWith(wallet, keySetOf(settled)))
  const picked = await candidateDeriving(settled, expectedL2Address, deriver.derive)
  if (!picked) throw platform.errors.passkeyMismatch()
  const { account, held } = await adoptRecoveredAccount(
    wallet,
    signIn,
    settled,
    picked.msk,
    picked.slot,
    await deriver.derive(picked.msk),
    attemptFrom(attempt),
    undefined,
    owns,
  )
  return keysFor(account, settled, picked.msk, () => owns() && held())
}
