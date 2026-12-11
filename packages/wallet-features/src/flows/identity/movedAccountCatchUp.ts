/**
 * A session catches up with a backup passkey added on another device: from its first balance on,
 * and for as long as it is open, it asks the tag's user record whether the wallet moved to a
 * two-key account and, when it did, adopts that account and reloads the page into it.
 */
import { WalletError } from "@obsidion/core/errors"
import type { PrfSlot } from "@obsidion/core/types"
import {
  deriveBootstrapKey,
  generationAddresses,
  holdsCancelledKey,
  rerootPending,
  resolveOxideIdentity,
  task,
  unlockedSessionKeys,
  type BackupRotationRecord,
  type KeyedSession,
  type OnboardingKeys,
  type OxideIdentityDeps,
  type Page,
  type ReadonlyStore,
  type RegistrationPage,
  type RotationMark,
  type Service,
  type Session,
  type Task,
  type TransferScanDeps,
  type WalletIdentity,
  type WalletPlatform,
  type Write,
} from "@obsidion/front-core/headless"
import { markMovedAccount, movedAccount, sameAddress } from "./movedAccount"
import {
  accountSaved,
  adoptRecoveredAccount,
  deriveAddressWith,
  markCommitted,
  recoveryRecord,
  type AdoptedKey,
  type AdoptionAuth,
  type SignInDeps,
} from "./passkeyAccount"

const sessionChanged = () =>
  new WalletError("account.sessionChanged", "the session changed while the passkey prompt was open")

type ValueOf<S> = S extends Service<infer V> ? V : never
type ObsidionWallet = ValueOf<TransferScanDeps["wallet"]>
type ObsidionAccount = ValueOf<TransferScanDeps["account"]>
type ContractService = ValueOf<TransferScanDeps["contractService"]>

/** The tag's user record as the account service holds it: the key it names, and its set and slot. */
export interface RecordedKey {
  credentialId: string
  pubkey: string
  prfSlot?: PrfSlot
  passkeySet?: readonly string[]
  backup?: { account: string; envelope: string }
  transports?: readonly string[]
}

/** What the catch-up reads and writes of its session's auth. */
export interface CatchUpAuth
  extends Pick<AdoptionAuth, "recordRecoveryMetadata" | "sessionAddress"> {
  /** The unlocked session's master secret and signer; undefined while locked. */
  sessionKeys: KeyedSession["auth"]["sessionKeys"]
  /** The tag's user record at `address`. */
  accountRecord(address: string): Promise<RecordedKey | null | undefined>
  /** The signer over the record's key, as the set it moved to installs it. */
  providerFor(key: {
    credentialId: string
    pubkeyHex: string
    passkeys: readonly string[]
  }): AdoptedKey["authProvider"]
}

/** What the catch-up reads and writes of its session; a front passes its own, with more. */
export interface CatchUpSession
  extends Pick<
    Session,
    "identity" | "backupRotations" | "accountRecord" | "rotationMarks" | "cancelledApprovals"
  > {
  auth: CatchUpAuth
  device: ReadonlyStore<{ credentialId?: string | null }>
  page: Session["page"] &
    RegistrationPage &
    Pick<Page, "oxideGenerations" | "readAuthKeys"> & {
      platform: Pick<WalletPlatform, "storage" | "generations">
    }
  sessionLock<T>(run: () => Promise<T>): Promise<T>
}

/** The account's saved backup rotations; `loading` until the first read lands, `unreadable` once a read failed. */
export type SavedRotations = readonly BackupRotationRecord[] | "loading" | "unreadable"

/**
 * The chain reads and session writes the catch-up runs over `S`, the session its front passes.
 * They are not in front-core yet, so the front's Task builder hands them over; a test passes fakes.
 */
export interface CatchUpDeps<S extends CatchUpSession = CatchUpSession> {
  /** The session's saved backup rotations, as the backup passkey domain reads them. */
  savedRotations: (session: S) => SavedRotations
  /** Whether the device's committed account is still the session's, so work begun under it may write. */
  stillCommitted: (session: S) => boolean
  /** What an adoption over the session signs in with. */
  signInDeps: (session: S) => SignInDeps
  /** Saves `snapshot` to the signed-in account's record. */
  applySnapshot: (session: S, snapshot: ReturnType<typeof accountSaved>) => Promise<unknown>
  /** `stage` writes in the identity's transaction, on the committed namespace's database. */
  saveIdentity: (
    page: S["page"],
    identity: WalletIdentity,
    stage: (w: Write) => Promise<void>,
    stillOwns?: () => boolean,
  ) => Promise<void>
  /** Reloads the page into `address` when the session switched to it. */
  reload: (session: S, address: string) => unknown
}

/** The identity generations the catch-up resolves over, as the page reads them. */
type GenerationsRead = Page["oxideGenerations"]

/** How often an open session asks again, shown and hidden. */
const RECHECK_MS = 60_000
const RECHECK_HIDDEN_MS = 5 * 60_000

/**
 * Runs after the first balance, then every minute while shown, every five while hidden, and at
 * once on show, so a session left open while a backup is added elsewhere follows the move. Hiding
 * never aborts a run, which may be past its commit. A failed read backs off. The adding device's
 * own rotation, loaded or still loading, holds it off: that device switches itself. The catalog is
 * read once per wallet; a recheck reads only the chain's record and keys.
 */
export function movedAccountCatchUp<S extends CatchUpSession>(
  needs: {
    session: S
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    contractService: Service<ContractService>
  },
  deps: CatchUpDeps<S>,
): Task {
  let read:
    | { wallet: ObsidionWallet; contractService: ContractService; generations: OxideIdentityDeps }
    | undefined
  const generationsOf: GenerationsRead = async (wallet, contractService) => {
    if (read?.wallet === wallet && read.contractService === contractService) return read.generations
    const generations = await needs.session.page.oxideGenerations(wallet, contractService)
    // An incomplete catalog proves nothing: the next check reads it again.
    if (!generations.catalogIncomplete) read = { wallet, contractService, generations }
    return generations
  }
  return task("movedAccountCatchUp", {
    needs: { wallet: needs.wallet, account: needs.account, contractService: needs.contractService },
    after: { firstBalance: true },
    every: RECHECK_MS,
    whenHidden: RECHECK_HIDDEN_MS,
    backoff: { baseMs: 10_000, maxMs: 5 * 60_000 },
    run: ({ wallet, contractService, signal }) =>
      catchUpMovedAccount(needs.session, wallet, contractService, signal, deps, generationsOf),
  })
}

/**
 * The check and the switch. Nothing is written unless the tag's record names the two-key account
 * the session's key and one more derive; the adoption then commits, rewrites the record under the
 * new session and saves its snapshot, and the page reloads into it. A run that failed past its
 * commit left the session on the two-key account with some of those writes undone; the next run
 * finds the session there and finishes them, with no second commit.
 */
export async function catchUpMovedAccount<S extends CatchUpSession>(
  session: S,
  wallet: ObsidionWallet,
  contractService: ContractService,
  signal: AbortSignal,
  deps: CatchUpDeps<S>,
  generationsOf: GenerationsRead = (wallet, contractService) =>
    session.page.oxideGenerations(wallet, contractService),
): Promise<void> {
  const { auth, device } = session
  const keys = await unlockedSessionKeys(session, wallet)
  // Another account's sign-in reloads the page: this session's run writes nothing for it.
  if (!keys || !deps.stillCommitted(session)) return
  const current = keys.account.getAddress().toString()
  const saved = deps.savedRotations(session)
  if (saved === "loading") throw new WalletError("wallet.notReady", "backup rotations not read")
  if (saved === "unreadable" || rerootPending(saved, current)) return
  const { credentialId } = device.get()
  if (!credentialId) return
  // The record is read at the address it names: the one before, when the run that committed the
  // move failed to rewrite it.
  const recorded = (await auth.sessionAddress()) ?? current
  const record = await auth.accountRecord(recorded)
  if (!record || record.credentialId !== credentialId || !record.prfSlot) return
  const slot = record.prfSlot
  // A rotation saved on this device since the reads began switches the account itself.
  const owns = () => {
    const now = deps.savedRotations(session)
    return (
      !signal.aborted &&
      deps.stillCommitted(session) &&
      device.get().credentialId === credentialId &&
      typeof now !== "string" &&
      !rerootPending(now, current)
    )
  }
  const { page } = session
  const generations = await generationsOf(wallet, contractService)
  const bootstrap = deriveBootstrapKey(keys.secretKey).address
  const outcome = await resolveOxideIdentity(
    generations,
    bootstrap,
    recorded,
    generationAddresses(page, keys.pubkeyHex)(keys.secretKey, recorded),
  )
  if (outcome.kind === "verified") {
    if (sameAddress(recorded, current)) await finishSwitch(session, deps, keys, record, slot, owns)
    return
  }
  if (outcome.kind !== "unverified") return
  const moved = await movedAccount({
    generations,
    bootstrap,
    accounts: outcome.accounts,
    record,
    msk: keys.secretKey,
    readAuthKeys: (account) => page.readAuthKeys(account),
    derive: (msk, passkeys) => deriveAddressWith(wallet, passkeys)(msk),
  })
  if (!moved) return
  const left = await leftOf(session, moved.passkeys)
  // The session already holds the moved account: a run before committed it and failed to record it.
  if (sameAddress(moved.address, current)) {
    return finishSwitch(session, deps, keys, record, slot, owns, moved.passkeys, left)
  }
  const { held, session: committed } = await adoptRecoveredAccount(
    wallet,
    deps.signInDeps(session),
    {
      credentialId: record.credentialId,
      pubkey: record.pubkey,
      passkeys: moved.passkeys,
      staleSet: record.passkeySet ?? [record.pubkey],
      expectedAddress: recorded,
      backup: record.backup,
      transports: record.transports,
      authProvider: auth.providerFor({
        credentialId,
        pubkeyHex: record.pubkey,
        passkeys: moved.passkeys,
      }),
    },
    keys.secretKey,
    slot,
    moved.address,
    signal,
    undefined,
    owns,
  )
  // Written only while this commit still owns the session.
  try {
    await committed.sessionLock(async () => {
      if (!held()) throw sessionChanged()
      await moveIdentity(session, deps, moved.address, held, left)
      if (!held()) throw sessionChanged()
    })
  } catch (err) {
    throw markCommitted(err)
  }
  markMovedAccount(session.page.platform.storage, moved.address)
  deps.reload(session, moved.address)
}

/**
 * What the switch's mark says stays at the address before: the catch-up moves no money. An account
 * that lists the key of an add cancelled here got that add after all.
 */
async function leftOf(
  session: CatchUpSession,
  passkeys: readonly string[],
): Promise<NonNullable<RotationMark["left"]>> {
  const { cancelledApprovals } = session
  await cancelledApprovals.ready
  return holdsCancelledKey(cancelledApprovals.view.get().records, passkeys)
    ? "afterAll"
    : "elsewhere"
}

/**
 * The identity row follows the account, with the rotation mark that keeps what the old address
 * settled in the same write; a row naming the address already, or none, stays.
 */
async function moveIdentity<S extends CatchUpSession>(
  session: S,
  deps: Pick<CatchUpDeps<S>, "saveIdentity">,
  address: string,
  stillOwns?: () => boolean,
  left?: RotationMark["left"],
): Promise<void> {
  const identity = session.identity.get().value
  if (!identity || sameAddress(identity.address, address)) return
  const { rotationMarks } = session
  await rotationMarks.ready
  await deps.saveIdentity(
    session.page,
    { ...identity, address },
    (w) => rotationMarks.moved(identity.address, address, w, left),
    stillOwns,
  )
}

/**
 * The writes of a switch to the account the session holds, each where it still names the one
 * before: the record, when `passkeys` (the set it moved to) is given, the snapshot, and the identity
 * row. Written while this session's account is the committed one, and a page whose stores loaded
 * for the one before reloads. Home says the wallet moved only when the record moved here.
 */
async function finishSwitch<S extends CatchUpSession>(
  session: S,
  deps: Pick<CatchUpDeps<S>, "saveIdentity" | "reload" | "applySnapshot">,
  keys: OnboardingKeys,
  record: RecordedKey,
  slot: PrfSlot,
  owns: () => boolean,
  passkeys?: readonly string[],
  left?: RotationMark["left"],
): Promise<void> {
  const address = keys.account.getAddress().toString()
  const snapshot = accountSaved(keys.account, record.credentialId, record.pubkey)
  const stored = await session.accountRecord?.get()
  const staleSnapshot = stored !== undefined && stored.completeAddress !== snapshot.completeAddress
  const before = session.identity.get().value?.address
  const staleIdentity = before !== undefined && !sameAddress(before, address)
  if (passkeys === undefined && !staleSnapshot && !staleIdentity) return
  await session.sessionLock(async () => {
    if (!owns()) throw sessionChanged()
    if (passkeys) {
      await session.auth.recordRecoveryMetadata(
        recoveryRecord({ ...record, passkeys }, address, slot),
        owns,
      )
    }
    if (staleSnapshot) await deps.applySnapshot(session, snapshot)
    if (staleIdentity) await moveIdentity(session, deps, address, owns, left)
    if (!owns()) throw sessionChanged()
  })
  if (passkeys) markMovedAccount(session.page.platform.storage, address)
  deps.reload(session, address)
}
