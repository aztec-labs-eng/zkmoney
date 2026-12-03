/**
 * A passkey's account adopted on this wallet: the key source, the ceremony behind the screen's gate,
 * the settle of the passkey's key, and the commit and save of the account it opens.
 */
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

/** The key an adoption commits and records: a ceremony's result, or a record the session already holds. */
export interface AdoptedKey {
  credentialId: string
  pubkey: string
  authProvider: AuthProvider
  /** Every key of the account, as `pubkey` is encoded, in the account's order; absent means the signer alone. */
  passkeys?: readonly string[]
  /** Set on a backup credential: the Ethereum account its envelope is bound to, and the envelope. */
  backup?: { account: string; envelope: string }
  transports?: readonly string[]
  /** The record's key set when the chain's list moved past it: the record is rewritten to `passkeys`. */
  staleSet?: readonly string[]
  /** The address the incoming record names. */
  expectedAddress?: string
  /** Where the account record says the passkey lives; its own assertion proves the backup flag. */
  facts?: PasskeyFacts
}

/** A recovery's result, settled: the key, its account's set, and both candidate master keys. */
export type RecoveredKey = AdoptedKey & RecoveredCandidates
/**
 * A recovery whose public key is not yet settled: `settle` asks the passkey a second time, and
 * resolves with `R`, the settled result as the auth service names it.
 */
export type UnsettledKey<R extends RecoveredKey = RecoveredKey> = RecoveredCandidates & {
  settle(pubkey?: string, attempt?: AbortSignal, passkeys?: readonly string[]): Promise<R>
}

const isUnsettled = <R extends RecoveredKey>(
  result: R | UnsettledKey<R>,
): result is UnsettledKey<R> => typeof result === "object" && result !== null && "settle" in result

/** The record an adoption writes for its key, as the auth service saves it. */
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

/** Where a passkey lives, as the account record names it, in the record an adoption writes. */
export const recordedFacts = (
  facts: PasskeyFacts | undefined,
): Pick<RecoveryRecord, "authenticatorType" | "prfAaguid" | "securityKey" | "backupEligible"> => ({
  authenticatorType: facts?.securityKey ? "security-key" : "platform",
  ...(facts?.aaguid && { prfAaguid: facts.aaguid }),
  ...(facts?.securityKey && { securityKey: true }),
  ...(facts?.backupEligible !== undefined && { backupEligible: facts.backupEligible }),
})

/** What an adoption asks the auth service of the session it starts in. */
export interface AdoptionAuth {
  recordRecoveryMetadata(record: RecoveryRecord, stillOwns?: () => boolean): Promise<void>
  /** The address the page's stores were loaded for: the session's record's. */
  sessionAddress(): Promise<string | undefined>
  /** The page's stores hold another address than the one the session moved to. */
  markRecordsStale(): void
  /** Whether the session committed as `generation` is still the auth's, with no commit saving over it. */
  sessionHeld(generation: number): boolean
}

/** Where a sign-in saves the account it adopted: the session's record once the commit lands. */
export type AccountsOf = () => Pick<AccountRecord, "apply">

/** A session an adoption goes on in: its lock, and the account record a save writes. */
export type AdoptedSession = Pick<Session, "accountRecord"> & {
  sessionLock<T>(run: () => Promise<T>): Promise<T>
}

/**
 * The session a sign-in starts in: its auth, and the page whose front reports the key's commit and
 * names a changed session.
 */
export interface SignInScope {
  auth: AdoptionAuth
  page: { platform: Pick<WalletPlatform, "errors" | "telemetry"> }
}

/**
 * What a sign-in takes: the session it starts in, where it saves the account, and the front's
 * commit of its key, which makes the committed namespace's session current.
 */
export interface SignInDeps<
  S extends AdoptedSession = AdoptedSession,
  Scope extends SignInScope = SignInScope,
> {
  session: Scope
  accounts: AccountsOf
  /** Commits the key over `scope`; false when the commit lost the session's ownership before it saved. */
  commit(
    scope: Scope,
    input: { secretKey: Fr; authProvider: AuthProvider },
    stillOwns: () => boolean,
  ): Promise<{ generation: number; session: S } | false>
  /** The session a hand-off of `account` opens over `session`'s namespace, which reads its save. */
  handOff(session: S, account: ObsidionAccount): S
}

/**
 * Whether the account a sign-in committed must reload the page before anything writes its records:
 * the records this page loaded went stale, the page served another account before it, or the
 * session no longer serves the account the device committed.
 */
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

/** The record an adoption writes for its key: the account `derived` under the key's set. */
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

/** The save of the account a reload's session unlocks: `account`, signed by the passkey. */
export const accountSaved = (
  account: ObsidionAccount,
  credentialId: string,
  pubkey: string,
): Extract<AccountEvent, { type: "saved" }> => ({
  type: "saved",
  completeAddress: account.getCompleteAddress().toString(),
  signer: { credentialId, pubkey, authenticatorType: "platform" },
})

/** Persist the account so a reload's session can unlock it. */
async function persistAccount(
  accounts: AccountsOf,
  account: ObsidionAccount,
  credentialId: string,
  pubkey: string,
) {
  await accounts().apply(accountSaved(account, credentialId, pubkey))
}

/**
 * Adopt a resolved candidate: record the breadcrumb against `derived`, the address the anchors
 * named, commit the MSK, then build the account on this wallet and persist its record — the shared
 * tail of every recovery flow. Only called with a candidate an anchor named. The record precedes
 * the commit so a failure after it still leaves a record the next unlock verifies against; a stale
 * record (one the chain's list moved past) is the exception, rewritten only once the session has
 * switched, since the session it was opened over proves its cache against it until then.
 * `beforeCommit` runs once the record exists and before storage moves to the new account: the last
 * moment the previous account's records can be closed where they live. The account is built only
 * after the commit, because building it installs its signer on the wallet's account for that
 * address: two keys of one account derive one address, so a backup sign-in on a browser whose root
 * session is live would otherwise re-sign the live account before the switch and leave it so when
 * the attempt is cancelled or fails. A failure past the commit is reported as committed. The
 * attempt's cancel and the caller's `stillOwns` make one ownership predicate, asked before every
 * write up to the commit and by each store under its own lock: a cancel that landed on the way
 * ends in the cancel, and nothing is written after it. Past the commit the session names this
 * account, so its record and snapshot are finished whatever the attempt did; the commit's
 * generation is the ownership from then on, asked under the session lock — where a commit
 * publishes its tuple and moves the generation in one turn — as the record is rewritten, before
 * the account is built, and as its snapshot is saved: a newer commit or a sign-out since ends the
 * work as the front's session-changed error, with nothing written into the session that replaced
 * it, and a commit cancelled as it saved is waited out, the session put back, the work going on.
 * The build itself is not fenced: an account a newer session outran may still be registered and
 * cached on the wallet; only what names the session is. The caller gets the account with `held`,
 * the ownership it was saved under, for whatever it hands on.
 */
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
  // The session switches here; a cancel that landed during the awaits above must not switch it.
  if (ended()) throw gateCancelled()
  // The address the page's stores were loaded for, read while that session is still the one.
  const before = await auth.sessionAddress()
  const input = { secretKey: msk, authProvider: recovered.authProvider }
  const committed = await signIn.commit(start, input, owns)
  if (committed === false) throw gateCancelled()
  const { generation, session } = committed
  platform.telemetry.keyCommitted(recovered)
  // The address moved under the same key: the page's stores still hold the old one. The session's
  // own address is the evidence; the incoming record's stands in only when there was no session.
  const from = before ?? recovered.expectedAddress
  if (from !== undefined && from.toLowerCase() !== derived.toLowerCase()) auth.markRecordsStale()
  const held = () => auth.sessionHeld(generation)
  try {
    // A commit saving over this session is waited out: one cancelled as it saved put the session
    // back, and the work goes on.
    await session.sessionLock(async () => {
      if (!held()) throw sessionChanged()
      if (staleRecord) await writeRecord(held)
      if (!held()) throw sessionChanged()
    })
    const account = await wallet.createObsidionAccount(msk, recovered.authProvider)
    await session.sessionLock(async () => {
      if (!held()) throw sessionChanged()
      await persistAccount(signIn.accounts, account, recovered.credentialId, recovered.pubkey)
      // A sign-out that landed during the save owns the session: the snapshot stays, the account
      // reaches no caller.
      if (!held()) throw sessionChanged()
    })
    // A save over a record that failed to open is read by the session the hand-off opens.
    const failed = session.accountRecord?.view.get().failed
    return { account, held, session: failed ? signIn.handOff(session, account) : session }
  } catch (err) {
    throw markCommitted(err)
  }
}

/**
 * The session had already switched when this error was thrown: a screen must not read it as an
 * arrival failure, and a switch to the same account moves no storage id that could tell it so.
 */
export const isCommittedFailure = (err: unknown): boolean =>
  typeof err === "object" && err !== null && (err as { committed?: boolean }).committed === true

export const markCommitted = (err: unknown): unknown =>
  typeof err === "object" && err !== null ? Object.assign(err, { committed: true }) : err

/** `deriveAccountAddress` bound to the wallet and the account's key set, in the string form every anchor compares. */
export const deriveAddressWith =
  (wallet: ObsidionWallet, passkeys: readonly string[]) => async (msk: Fr) =>
    (await wallet.deriveAccountAddress(msk, passkeys)).toString()

/** The key set a settled recovery derives with: the account's when it was read, else the signer alone. */
export const keySetOf = (recovered: Pick<AdoptedKey, "passkeys" | "pubkey">): readonly string[] =>
  recovered.passkeys ?? [recovered.pubkey]

/**
 * Which existing passkey to enter with: the credential to assert with. `discover` leaves the
 * browser's list open instead of naming a credential; `chooser` bypasses the cache so the user
 * picking a different passkey is never answered by a saved key.
 */
export interface PasskeyHints {
  credentialId?: string
  discover?: boolean
  chooser?: boolean
}

/**
 * Which passkey a ceremony asks for: a tag's account and its keys, a known credential, or the open
 * chooser. `discover` runs a discoverable ceremony (no credential pinned); `chooser` bypasses the
 * cache so no saved key answers; `phone` steers a laptop's prompt to the phone and bypasses the
 * cache the same way. `chosen` marks `credentialId` as the key the user picked among the account's.
 */
export type CeremonyRequest = {
  /** The tag's account and the keys it installed, as the auth service names them. */
  account?: object
  credentialId?: string
  /** The credentials a tag's credential list names, for a sign-up L1 does not hold yet. */
  credentialIds?: readonly string[]
  chosen?: boolean
  discover?: boolean
  chooser?: boolean
  phone?: boolean
}

/**
 * Where the key comes from, decided without a ceremony: the key this session already holds, or a
 * ceremony described by `request`.
 */
export type KeySource<R extends RecoveredKey = RecoveredKey> =
  | { kind: "cache"; result: R }
  | { kind: "ceremony-required"; request: CeremonyRequest }

/**
 * What a ceremony asks the auth service: the key it holds, a recovery, or a tag's account's passkey.
 * `R` is a settled recovery and `B` what a recovery begins with, as the service names them. `own`
 * is the attempt a request is reported as, of the type `O` the service reports under.
 */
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

/**
 * `restore: false` consults only a key already in memory: a call answering a tap must not start
 * the cache proof on the way to the prompt.
 */
export async function resolveKeySource<R extends RecoveredKey>(
  auth: { recoverFromCache(options?: { restore?: boolean }): Promise<R | undefined> },
  hints?: CeremonyRequest,
  options?: { restore?: boolean },
): Promise<KeySource<R>> {
  const request: CeremonyRequest = { ...hints }
  // The chooser and the phone are the user asking for another passkey or device, and a tag names
  // an account the answering key must prove it opens: no cached source may answer for them.
  if (request.chooser || request.phone || request.account) {
    return { kind: "ceremony-required", request }
  }
  const cached = await auth.recoverFromCache(
    options?.restore === false ? { restore: false } : undefined,
  )
  if (cached && heldKeyAnswers(cached, request)) return { kind: "cache", result: cached }
  return { kind: "ceremony-required", request }
}

/** Whether the key this session holds is the credential `request` names, or any key when it names none. */
function heldKeyAnswers(cached: RecoveredKey, request: CeremonyRequest): boolean {
  if (request.credentialIds) return request.credentialIds.includes(cached.credentialId)
  return !request.credentialId || cached.credentialId === request.credentialId
}

/**
 * The recovery `request` describes; unsettled when this browser holds no record for the passkey.
 * `signal`, when the gate handed one out, ends the prompt on the attempt's cancel.
 */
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

/** A gate that hands out no attempt signal (the tests' stand-ins) gets one that never cancels. */
export const attemptFrom = (signal: AbortSignal | undefined): AbortSignal =>
  signal ?? new AbortController().signal

/**
 * The ceremony `request` describes, after the screen's gate, with the attempt the gate started.
 * `cancel` is the caller's: checked before the gate opens an attempt and again before the prompt,
 * so a cancel during the reads that precede it starts nothing. A cancel past that point is the
 * screen's to hand to the gate, whose attempt the ceremony runs under; every write behind the
 * prompt asks the caller's cancel as well, through the ownership predicate each flow builds.
 */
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
    // A cancel mid-prompt comes back as the browser's abort; it is reported as the cancel.
    throwIfCancelled(attempt)
    throw err
  }
}

/**
 * Key material for `hints`: a ceremony-free source when one answers, else the gate and a ceremony. A
 * ceremony-free source runs under the caller's `cancel` as its attempt, so closing the screen ends
 * its adoption the way it ends a prompt's.
 */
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

/** A signing key the L1 read settled, with every key of the account that installed it. */
export interface InstalledKey {
  pubkeyHex: string
  passkeys: readonly string[]
}

/**
 * Settle a recovery's public key before the master key is resolved: the address depends on both,
 * so the key comes first. `installed`, the key the sign-in's L1 accounts installed at registration
 * with that account's key set, settles without a prompt; otherwise the passkey is asked a second
 * time, behind the gate so the user taps before a prompt that would otherwise open seconds after
 * the last one. The attempt's cancel is checked before every step this adds; nothing here writes.
 */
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
    // A cancel mid-prompt comes back as the browser's abort; it is reported as the cancel.
    throwIfCancelled(attempt)
    throw err
  }
  throwIfCancelled(attempt)
  return settled
}

/** An adopted account's key material: what the claim and subscription steps need of it. */
export interface AccountKeys {
  account: ObsidionAccount
  secretKey: Fr
  authProvider: AuthProvider
  /** 0x-prefixed 64-byte (x‖y) passkey R1 pubkey. */
  pubkeyHex: string
}

async function keysFor(
  account: ObsidionAccount,
  recovered: Pick<AdoptedKey, "authProvider">,
  secretKey: Fr,
  active?: () => boolean,
): Promise<AccountKeys> {
  // The commit has landed and the session has switched, but the keys are only now handed to the
  // caller. A scope cancelled, or a session replaced, in that window (a modal closed, the gate
  // cancelled, a newer commit), before or during the key read, stops here, so no sweep or pending
  // step runs against a session the user walked away from.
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

/** The candidate that derives `address`, if either does. A failed derivation propagates. */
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

/**
 * Reuse an EXISTING passkey for an account this browser already knows the address of (a pending
 * registration's `l2Address`, or a nameless identity's) instead of minting a fresh credential.
 * Both candidate keys are derived and the one that reproduces `expectedL2Address` is adopted; when
 * neither does, the front's passkey mismatch is thrown having mutated nothing. `signal` is the
 * caller's cancel — a closed sheet — and ends the adoption anywhere before the commit, prompt or no
 * prompt; past the commit the account is still built and saved, and the keys reach only a scope
 * still open over the session that saved them.
 */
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
  // The attempt owns the prompt; the caller's cancel owns everything after it.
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
