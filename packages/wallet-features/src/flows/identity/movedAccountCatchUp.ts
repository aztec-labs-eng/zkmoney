import { WalletError } from "@obsidion/core/errors"
import type { PrfSlot } from "@obsidion/core/types"
import {
  deriveBootstrapKey,
  generationAddresses,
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

export interface RecordedKey {
  credentialId: string
  pubkey: string
  prfSlot?: PrfSlot
  passkeySet?: readonly string[]
  backup?: { account: string; envelope: string }
  transports?: readonly string[]
}

export interface CatchUpAuth
  extends Pick<AdoptionAuth, "recordRecoveryMetadata" | "sessionAddress"> {
  sessionKeys: KeyedSession["auth"]["sessionKeys"]
  accountRecord(address: string): Promise<RecordedKey | null | undefined>
  providerFor(key: {
    credentialId: string
    pubkeyHex: string
    passkeys: readonly string[]
  }): AdoptedKey["authProvider"]
}

export interface CatchUpSession
  extends Pick<Session, "identity" | "backupRotations" | "accountRecord" | "rotationMarks"> {
  auth: CatchUpAuth
  device: ReadonlyStore<{ credentialId?: string | null }>
  page: Session["page"] &
    RegistrationPage &
    Pick<Page, "oxideGenerations" | "readAuthKeys"> & {
      platform: Pick<WalletPlatform, "storage" | "generations">
    }
  sessionLock<T>(run: () => Promise<T>): Promise<T>
}

export type SavedRotations = readonly BackupRotationRecord[] | "loading" | "unreadable"

export interface CatchUpDeps<S extends CatchUpSession = CatchUpSession> {
  savedRotations: (session: S) => SavedRotations
  stillCommitted: (session: S) => boolean
  signInDeps: (session: S) => SignInDeps
  applySnapshot: (session: S, snapshot: ReturnType<typeof accountSaved>) => Promise<unknown>
  saveIdentity: (
    page: S["page"],
    identity: WalletIdentity,
    stage: (w: Write) => Promise<void>,
    stillOwns?: () => boolean,
  ) => Promise<void>
  reload: (session: S, address: string) => unknown
}

type GenerationsRead = Page["oxideGenerations"]

const RECHECK_MS = 60_000
const RECHECK_HIDDEN_MS = 5 * 60_000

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
  if (!keys || !deps.stillCommitted(session)) return
  const current = keys.account.getAddress().toString()
  const saved = deps.savedRotations(session)
  if (saved === "loading") throw new WalletError("wallet.notReady", "backup rotations not read")
  if (saved === "unreadable" || rerootPending(saved, current)) return
  const { credentialId } = device.get()
  if (!credentialId) return
  const recorded = (await auth.sessionAddress()) ?? current
  const record = await auth.accountRecord(recorded)
  if (!record || record.credentialId !== credentialId || !record.prfSlot) return
  const slot = record.prfSlot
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
  if (sameAddress(moved.address, current)) {
    return finishSwitch(session, deps, keys, record, slot, owns, moved.passkeys)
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
  try {
    await committed.sessionLock(async () => {
      if (!held()) throw sessionChanged()
      await moveIdentity(session, deps, moved.address, held)
      if (!held()) throw sessionChanged()
    })
  } catch (err) {
    throw markCommitted(err)
  }
  markMovedAccount(session.page.platform.storage, moved.address)
  deps.reload(session, moved.address)
}

async function moveIdentity<S extends CatchUpSession>(
  session: S,
  deps: Pick<CatchUpDeps<S>, "saveIdentity">,
  address: string,
  stillOwns?: () => boolean,
): Promise<void> {
  const identity = session.identity.get().value
  if (!identity || sameAddress(identity.address, address)) return
  const { rotationMarks } = session
  await rotationMarks.ready
  await deps.saveIdentity(
    session.page,
    { ...identity, address },
    (w) => rotationMarks.moved(identity.address, address, w),
    stillOwns,
  )
}

async function finishSwitch<S extends CatchUpSession>(
  session: S,
  deps: Pick<CatchUpDeps<S>, "saveIdentity" | "reload" | "applySnapshot">,
  keys: OnboardingKeys,
  record: RecordedKey,
  slot: PrfSlot,
  owns: () => boolean,
  passkeys?: readonly string[],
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
    if (staleIdentity) await moveIdentity(session, deps, address, owns)
    if (!owns()) throw sessionChanged()
  })
  if (passkeys) markMovedAccount(session.page.platform.storage, address)
  deps.reload(session, address)
}
