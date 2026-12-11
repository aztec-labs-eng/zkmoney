import type {
  BackupRotationRecord,
  RerootCheckpoints,
  StoredRecoveryMetadata,
} from "@obsidion/front-core/headless"
import { WalletError } from "@obsidion/front-core/headless"
import type { AlphaAuthProvider, ObsidionAccount, RecoveryMetadata } from "@obsidion/sdk"
import type { SavingsState } from "./backupPasskeyFacts"

/** How a re-root ends once the session it started on is gone: nothing more is saved or shown. */
export const sessionChanged = () => new WalletError("aborted", "the session changed")

export interface RerootDeps {
  /** The address the account contract derives for `set`. */
  derive(set: readonly string[]): Promise<string>
  /** The session's root passkey, as the identity map names it. */
  root: { credentialId: string; pubkeyHex: string }
  /** The root's record for the one-key account; its fields carry over to the two-key one, never a `backup`. */
  rootRecord(): Promise<RecoveryMetadata | undefined>
  /** Snapshots the session the re-root starts on; the returned check fails once it ends. */
  session(): () => boolean
  /** The root passkey's signer over `set`. */
  providerFor(set: readonly string[]): AlphaAuthProvider
  account(provider: AlphaAuthProvider): Promise<ObsidionAccount>
  /**
   * Saves `records` and `account` as the browser's account in one write, which throws and saves
   * nothing unless `held()` inside it. A reload's cached-key check needs the session's record and
   * the saved account to name the same address.
   */
  persist(
    account: ObsidionAccount,
    records: readonly StoredRecoveryMetadata[],
    held: () => boolean,
  ): Promise<void>
  /**
   * Installs `provider` as the session's signer; the stored session keeps its key and credential.
   * Throws when the session ended under it.
   */
  commit(provider: AlphaAuthProvider): Promise<void>
  /**
   * Points the identity at `account`'s address. The action gate opens once it moves, so it follows
   * the switch to `account`.
   */
  moveIdentity(account: ObsidionAccount): Promise<void>
  /** Hands the page the account it now runs on. */
  switchAccount(account: ObsidionAccount): void
  /**
   * Where the account's Savings moves stand: a deposit that lands after the switch is paid to the
   * one-key address, which nothing here claims.
   */
  savings(): SavingsState
}

const sameHex = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const hex0x = (hex: string) => (hex.startsWith("0x") ? hex : `0x${hex}`)

/**
 * The identity records of a two-key account: the root's, carrying over its one-key record's fields
 * but never a `backup`, and the backup's, with the envelope that opens the wallet sealed for
 * `owner`. Both name the set and its address.
 */
export function passkeySetRecords(input: {
  root: { credentialId: string; pubkeyHex: string }
  /** The root's record for the one-key account. */
  rootRecord: RecoveryMetadata | undefined
  backup: BackupRotationRecord["backup"] & { envelopeHex: string }
  /** The L1 account the envelope is sealed for. */
  owner: string
  address: string
  set: readonly string[]
}): StoredRecoveryMetadata[] {
  const { root, rootRecord, backup, owner, address, set } = input
  const { backup: _, ...carried } = rootRecord ?? {}
  return [
    {
      ...carried,
      credentialId: root.credentialId,
      l2Address: address,
      pubkey: rootRecord?.pubkey ?? root.pubkeyHex,
      isMskRoot: true,
      passkeySet: set,
    },
    {
      credentialId: backup.credentialId,
      l2Address: address,
      pubkey: backup.pubkeyHex,
      isMskRoot: false,
      backup: {
        account: owner,
        envelope: hex0x(backup.envelopeHex),
        ...(backup.pointer && { pointer: backup.pointer }),
      },
      passkeySet: set,
      prfSlot: backup.prfSlot,
      ...(backup.prfAaguid ? { prfAaguid: backup.prfAaguid } : {}),
      authenticatorType: backup.securityKey ? "security-key" : "platform",
      ...(backup.securityKey ? { securityKey: true } : {}),
      ...(backup.backupEligible !== undefined && { backupEligible: backup.backupEligible }),
      ...(backup.transports ? { transports: backup.transports } : {}),
      ...(backup.nonDiscoverable && { nonDiscoverable: true }),
      userHandle: backup.userHandle,
    },
  ]
}

/**
 * Moves this browser's one-key account to the two-key set of the root and `backup`: the identity
 * map names the set under both passkeys and the saved account moves to the two-key address in one
 * write, then the session signs over the set and the page switches. Nothing is saved until the
 * account is built, so a reload during the build finds the one-key wallet. `address`, when given,
 * is the two-key address a signed change names; a set that derives any other is refused before
 * anything is built.
 */
export async function moveToPasskeySet(
  deps: Omit<RerootDeps, "moveIdentity">,
  input: {
    backup: BackupRotationRecord["backup"] & { envelopeHex: string }
    /** The L1 account the envelope is sealed for. */
    owner: string
    address?: string
  },
): Promise<ObsidionAccount> {
  const { backup } = input
  const held = deps.session()
  const set = [deps.root.pubkeyHex, backup.pubkeyHex]
  const address = await deps.derive(set)
  if (input.address !== undefined && !sameHex(address, input.address)) {
    throw new WalletError(
      "backupPasskey.changeMismatch",
      "the two-key address does not match the signed change",
    )
  }

  const records = passkeySetRecords({
    root: deps.root,
    rootRecord: await deps.rootRecord(),
    backup,
    owner: input.owner,
    address,
    set,
  })

  const provider = deps.providerFor(set)
  const account = await deps.account(provider)
  if (!sameHex(account.getAddress().toString(), address))
    throw new WalletError("invariant", "the two-key account is not at the set's address")
  // A sign-out that landed meanwhile owns the session: nothing more is saved or shown for it.
  if (!held()) throw sessionChanged()
  await deps.persist(account, records, held)
  // The signer changes only once the records name its address: the previous-account watcher
  // searches again on a new signer, so a search before the save would find nothing for good.
  await deps.commit(provider)
  deps.switchAccount(account)
  return account
}

/**
 * Makes this browser the two-key wallet once the key is installed: the account moves to the set
 * the signed change names, and the identity follows. Every step is written again on a resume; none
 * is undone. The deposit gateway rebuilds its account from the new signer on its next pass. Until
 * it has switched, it stops while the Savings moves are unread or one has yet to land, and a later
 * resume goes on.
 */
export async function rerootToPasskeySet(
  deps: RerootDeps,
  record: BackupRotationRecord,
  checkpoint: (fields: RerootCheckpoints) => Promise<void>,
): Promise<RerootCheckpoints> {
  const { plan, backup } = record
  if (!plan || !backup.envelopeHex)
    throw new WalletError("backupPasskey.changeUnsigned", "nothing signed to install")
  // A backup-passkey session would pair the backup with itself and derive the wrong address.
  const signed = record.rotation?.expectedKeys[0]?.key
  if (signed && !sameHex(`${signed.qx.slice(2)}${signed.qy.slice(2)}`, deps.root.pubkeyHex)) {
    throw new WalletError("account.firstPasskeyRequired")
  }
  if (!record.reroot?.switched) {
    const savings = deps.savings()
    if (savings === "unread")
      throw new WalletError("backupPasskey.savingsUnread", "the Savings moves are unread")
    if (savings === "moving")
      throw new WalletError("backupPasskey.savingsMoving", "a Savings move has yet to land")
  }
  const account = await moveToPasskeySet(deps, {
    backup: { ...backup, envelopeHex: backup.envelopeHex },
    owner: record.owner,
    address: plan.address,
  })
  await deps.moveIdentity(account)
  await checkpoint({ switched: true })
  return { switched: true, rebound: true }
}
