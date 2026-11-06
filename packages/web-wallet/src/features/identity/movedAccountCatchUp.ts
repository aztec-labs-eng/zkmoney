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
import type { ContractService, ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { SessionChangedError } from "../../platform/auth/sessionErrors"
import { saveIdentity } from "../../session/account"
import { signedInAccount, type Session } from "../../session/session"
import { reloadIfSessionSwitched } from "../../session/sessionReload"
import { stillCommitted } from "../../session/stillCommitted"
import { rotationView, savedRotations } from "../backupPasskey/backupRotations"
import { generationAddresses } from "../registration/generationAddresses"
import { loadOxideGenerations } from "../registration/oxideGenerations"
import { unlockedSessionKeys } from "../registration/registrationResume"
import { markMovedAccount, movedAccount } from "./movedAccount"
import { adoptRecoveredAccount, deriveAddressWith, markCommitted } from "./passkeyAccount"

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
 * new session and saves its snapshot, and the page reloads into it.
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
  const old = keys.account.getAddress().toString()
  const saved = savedRotations(rotationView(session).get())
  if (saved === "loading") throw new WalletError("wallet.notReady", "backup rotations not read")
  if (saved === "unreadable" || rerootPending(saved, old)) return
  const { credentialId } = device.get()
  if (!credentialId) return
  const record = await auth.accountRecord(old)
  if (!record || record.credentialId !== credentialId || !record.prfSlot) return
  const config = getConfig()
  const generations = await loadOxideGenerations(wallet, contractService, config)
  const bootstrap = deriveBootstrapKey(keys.secretKey).address
  const outcome = await resolveOxideIdentity(
    generations,
    bootstrap,
    old,
    generationAddresses(config, keys.pubkeyHex)(keys.secretKey, old),
  )
  if (outcome.kind === "verified") return finishSwitch(session, old, signal)
  if (outcome.kind !== "unverified") return
  const moved = await movedAccount({
    generations,
    bootstrap,
    accounts: outcome.accounts,
    record,
    msk: keys.secretKey,
    readAuthKeys: (account) =>
      createOxideL1Reader(l1PublicClient(config)).readAuthKeysCounted(
        account,
        MAX_PASSKEY_CANDIDATES,
      ),
    derive: (msk, passkeys) => deriveAddressWith(wallet, passkeys)(msk),
  })
  if (!moved) return
  // A rotation saved on this device since the reads began switches the account itself.
  const stillOwns = () => {
    const current = savedRotations(rotationView(session).get())
    return (
      stillCommitted(session) &&
      device.get().credentialId === credentialId &&
      typeof current !== "string" &&
      !rerootPending(current, old)
    )
  }
  const { held, session: committed } = await adoptRecoveredAccount(
    wallet,
    { session: { auth, device, page: session.page }, accounts: () => signedInAccount(session) },
    {
      credentialId: record.credentialId,
      pubkey: record.pubkey,
      passkeys: moved.passkeys,
      staleSet: record.passkeySet ?? [record.pubkey],
      expectedAddress: old,
      backup: record.backup,
      transports: record.transports,
      authProvider: auth.providerFor({
        credentialId,
        pubkeyHex: record.pubkey,
        passkeys: moved.passkeys,
      }),
    },
    keys.secretKey,
    record.prfSlot,
    moved.address,
    signal,
    undefined,
    stillOwns,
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
  session: Pick<Session, "database" | "device" | "identity">,
  address: string,
  stillOwns?: () => boolean,
): Promise<void> {
  const identity = session.identity.get().value
  if (!identity || identity.address.toLowerCase() === address.toLowerCase()) return
  await saveIdentity(session, { ...identity, address }, stillOwns)
}

/**
 * The tail of a switch whose identity write failed: the record and the snapshot name the account
 * the tag's record verifies, while the identity row still names the one before. It is moved here,
 * while this session's account is the committed one, and a page whose stores loaded for the one
 * before reloads.
 */
async function finishSwitch(
  session: CatchUpSession,
  address: string,
  signal: AbortSignal,
): Promise<void> {
  const before = session.identity.get().value?.address
  if (before === undefined || before.toLowerCase() === address.toLowerCase()) return
  const owns = () => !signal.aborted && stillCommitted(session)
  await session.sessionLock(async () => {
    if (!owns()) throw new SessionChangedError()
    await moveIdentity(session, address, owns)
    if (!owns()) throw new SessionChangedError()
  })
  reloadIfSessionSwitched(session, address)
}
