/**
 * A session opened from its cached key catches up with a backup passkey added on another device:
 * once per session it asks the tag's user record whether the wallet moved to a two-key account and,
 * when it did, adopts that account and reloads the page into it.
 */
import {
  MAX_PASSKEY_CANDIDATES,
  createOxideL1Reader,
  deriveBootstrapKey,
  rerootPending,
  resolveOxideIdentity,
  task,
  type Resource,
  type Task,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import type {
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
  PrfSlot,
  RecoveryMetadata,
} from "@obsidion/sdk"
import { l1PublicClient } from "../../config/oxideTuple"
import { SessionChangedError } from "../../platform/auth/sessionErrors"
import { saveIdentity, type OnboardingKeys } from "../../session/account"
import { signedInAccount, type Session } from "../../session/session"
import { reloadIfSessionSwitched } from "../../session/sessionReload"
import { stillCommitted } from "../../session/stillCommitted"
import { rotationView, savedRotations } from "../backupPasskey/backupRotations"
import { generationAddresses } from "../registration/generationAddresses"
import { loadOxideGenerations } from "../registration/oxideGenerations"
import { unlockedSessionKeys } from "../registration/registrationResume"
import { markMovedAccount, movedAccount, sameAddress } from "./movedAccount"
import {
  accountSaved,
  adoptRecoveredAccount,
  deriveAddressWith,
  markCommitted,
  recoveryRecord,
} from "./passkeyAccount"

/** What the catch-up reads and writes of its session. */
export type CatchUpSession = Pick<
  Session,
  | "auth"
  | "device"
  | "database"
  | "namespace"
  | "page"
  | "identity"
  | "backupRotations"
  | "accountRecord"
  | "sessionLock"
>

/**
 * Runs once per session, after the account is ready; a failed read tries again with backoff. The
 * adding device's own rotation, loaded or still loading, holds it off: that device switches itself.
 */
export function movedAccountCatchUp(deps: {
  session: CatchUpSession
  wallet: Resource<ObsidionWallet>
  account: Resource<ObsidionAccount>
  contractService: Resource<ContractService>
}): Task {
  return task("movedAccountCatchUp", {
    needs: { wallet: deps.wallet, account: deps.account, contractService: deps.contractService },
    every: "once",
    backoff: { baseMs: 10_000, maxMs: 5 * 60_000 },
    run: ({ wallet, contractService, signal }) =>
      catchUpMovedAccount(deps.session, wallet, contractService, signal),
  })
}

/**
 * The check and the switch. Nothing is written unless the tag's record names the two-key account
 * the session's key and one more derive; the adoption then commits, rewrites the record under the
 * new session and saves its snapshot, and the page reloads into it. A run that failed past its
 * commit left the session on the two-key account with some of those writes undone; the next run
 * finds the session there and finishes them, with no second commit.
 */
export async function catchUpMovedAccount(
  session: CatchUpSession,
  wallet: ObsidionWallet,
  contractService: ContractService,
  signal: AbortSignal,
): Promise<void> {
  const { auth, device } = session
  const keys = await unlockedSessionKeys(session, wallet)
  // Another account's sign-in reloads the page: this session's run writes nothing for it.
  if (!keys || !stillCommitted(session)) return
  const current = keys.account.getAddress().toString()
  const saved = savedRotations(rotationView(session).get())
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
    const now = savedRotations(rotationView(session).get())
    return (
      !signal.aborted &&
      stillCommitted(session) &&
      device.get().credentialId === credentialId &&
      typeof now !== "string" &&
      !rerootPending(now, current)
    )
  }
  const { page } = session
  const generations = await loadOxideGenerations(wallet, contractService, page)
  const bootstrap = deriveBootstrapKey(keys.secretKey).address
  const outcome = await resolveOxideIdentity(
    generations,
    bootstrap,
    recorded,
    generationAddresses(page, keys.pubkeyHex)(keys.secretKey, recorded),
  )
  if (outcome.kind === "verified") {
    if (sameAddress(recorded, current)) await finishSwitch(session, keys, record, slot, owns)
    return
  }
  if (outcome.kind !== "unverified") return
  const moved = await movedAccount({
    generations,
    bootstrap,
    accounts: outcome.accounts,
    record,
    msk: keys.secretKey,
    readAuthKeys: (account) =>
      createOxideL1Reader(l1PublicClient(page.config)).readAuthKeysCounted(
        account,
        MAX_PASSKEY_CANDIDATES,
      ),
    derive: (msk, passkeys) => deriveAddressWith(wallet, passkeys)(msk),
  })
  if (!moved) return
  // The session already holds the moved account: a run before committed it and failed to record it.
  if (sameAddress(moved.address, current)) {
    return finishSwitch(session, keys, record, slot, owns, moved.passkeys)
  }
  const { held, session: committed } = await adoptRecoveredAccount(
    wallet,
    { session: { auth, device, page: session.page }, accounts: () => signedInAccount(session) },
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
      if (!held()) throw new SessionChangedError()
      await moveIdentity(session, moved.address, held)
      if (!held()) throw new SessionChangedError()
    })
  } catch (err) {
    throw markCommitted(err)
  }
  markMovedAccount(moved.address)
  reloadIfSessionSwitched(session, moved.address)
}

/** The identity row follows the account; a row naming the address already, or none, stays. */
async function moveIdentity(
  session: Pick<Session, "identity" | "page">,
  address: string,
  stillOwns?: () => boolean,
): Promise<void> {
  const identity = session.identity.get().value
  if (!identity || sameAddress(identity.address, address)) return
  await saveIdentity(session.page, { ...identity, address }, stillOwns)
}

/**
 * The writes of a switch to the account the session holds, each where it still names the one
 * before: the record, when `passkeys` (the set it moved to) is given, the snapshot, and the identity
 * row. Written while this session's account is the committed one, and a page whose stores loaded
 * for the one before reloads. Home says the wallet moved only when the record moved here.
 */
async function finishSwitch(
  session: CatchUpSession,
  keys: OnboardingKeys,
  record: RecoveryMetadata,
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
    if (!owns()) throw new SessionChangedError()
    if (passkeys) {
      await session.auth.recordRecoveryMetadata(
        recoveryRecord({ ...record, passkeys }, address, slot),
        owns,
      )
    }
    if (staleSnapshot) await signedInAccount(session).apply(snapshot)
    if (staleIdentity) await moveIdentity(session, address, owns)
    if (!owns()) throw new SessionChangedError()
  })
  if (passkeys) markMovedAccount(address)
  reloadIfSessionSwitched(session, address)
}
