import type {
  BackupRotationRecord,
  RerootCheckpoints,
  StoredRecoveryMetadata,
} from "@obsidion/front-core/headless"
import { WalletError } from "@obsidion/front-core/headless"
import type { AlphaAuthProvider, ObsidionAccount, RecoveryMetadata } from "@obsidion/sdk"
import type { SavingsState } from "./backupPasskeyFacts"

export const sessionChanged = () => new WalletError("aborted", "the session changed")

export interface RerootDeps {
  derive(set: readonly string[]): Promise<string>
  root: { credentialId: string; pubkeyHex: string }
  rootRecord(): Promise<RecoveryMetadata | undefined>
  session(): () => boolean
  providerFor(set: readonly string[]): AlphaAuthProvider
  account(provider: AlphaAuthProvider): Promise<ObsidionAccount>
  persist(
    account: ObsidionAccount,
    records: readonly StoredRecoveryMetadata[],
    held: () => boolean,
  ): Promise<void>
  commit(provider: AlphaAuthProvider): Promise<void>
  moveIdentity(account: ObsidionAccount): Promise<void>
  switchAccount(account: ObsidionAccount): void
  savings(): SavingsState
}

const sameHex = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const hex0x = (hex: string) => (hex.startsWith("0x") ? hex : `0x${hex}`)

export function passkeySetRecords(input: {
  root: { credentialId: string; pubkeyHex: string }
  rootRecord: RecoveryMetadata | undefined
  backup: BackupRotationRecord["backup"] & { envelopeHex: string }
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

export async function moveToPasskeySet(
  deps: Omit<RerootDeps, "moveIdentity">,
  input: {
    backup: BackupRotationRecord["backup"] & { envelopeHex: string }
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
  if (!held()) throw sessionChanged()
  await deps.persist(account, records, held)
  await deps.commit(provider)
  deps.switchAccount(account)
  return account
}

export async function rerootToPasskeySet(
  deps: RerootDeps,
  record: BackupRotationRecord,
  checkpoint: (fields: RerootCheckpoints) => Promise<void>,
): Promise<RerootCheckpoints> {
  const { plan, backup } = record
  if (!plan || !backup.envelopeHex)
    throw new WalletError("backupPasskey.changeUnsigned", "nothing signed to install")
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
