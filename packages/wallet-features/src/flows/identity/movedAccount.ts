/**
 * Whether a one-key record's wallet moved to a two-key account on this rollup (a backup passkey
 * added on another device): the check a cached session and a record-pinned sign-in run once the
 * tag's user record names another address than the record's.
 */
import { bestEffortSync } from "@obsidion/core/errors"
import {
  authKeyPubkeyHex,
  MAX_PASSKEY_CANDIDATES,
  resolveOxideIdentity,
  type AnchoredKey,
  type BoundedAuthKeys,
  type RotationMark,
  type OxideIdentityDeps,
  type VerifiedOxideIdentity,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { normalizePubkeyHex } from "@obsidion/sdk"
import type { AccountHistory } from "../backupPasskey/accountHistory"

type Fr = AnchoredKey["msk"]
type Address = Parameters<typeof resolveOxideIdentity>[1]

export interface MovedAccountCheck {
  generations: OxideIdentityDeps
  /** This key's bootstrap address, which the generations' factories predict the account from. */
  bootstrap: Address
  /** The L1 account the unverified identity named. */
  accounts: readonly Address[]
  /** The record's key and set, as the sign-in anchored on them. */
  record: { pubkey: string; passkeySet?: readonly string[] }
  msk: Fr
  /** At most {@link MAX_PASSKEY_CANDIDATES} of the account's installed keys, with its total count. */
  readAuthKeys: (account: Address) => Promise<BoundedAuthKeys>
  /** The address `msk` derives under a key set, in the string form the anchors compare. */
  derive: (msk: Fr, passkeys: readonly string[]) => Promise<string>
}

/** The two-key account the wallet moved to: its verified identity, its key set and its address. */
export interface MovedAccount {
  identity: VerifiedOxideIdentity
  passkeys: readonly string[]
  address: string
}

export const sameAddress = (left: string, right: string) =>
  left.toLowerCase() === right.toLowerCase()

/**
 * The move, or undefined for every other shape: a record set that is not its key alone, a list that
 * is not exactly two distinct keys holding that key, a read short of the account's count or with a
 * key that is not 64 bytes, or a derived address the user record does not name on this rollup.
 * Read failures propagate.
 */
export async function movedAccount(check: MovedAccountCheck): Promise<MovedAccount | undefined> {
  const own = normalizePubkeyHex(check.record.pubkey)
  const set = (check.record.passkeySet ?? [own]).map(normalizePubkeyHex)
  if (check.accounts.length !== 1 || set.length !== 1 || set[0] !== own) return undefined
  const [account] = check.accounts
  const { entries, authKeyCount } = await check.readAuthKeys(account)
  const listed = entries.slice(0, MAX_PASSKEY_CANDIDATES)
  if (authKeyCount > listed.length) return undefined
  const keys: string[] = []
  for (const entry of listed) {
    const key = authKeyPubkeyHex(entry)
    if (!key) return undefined
    if (!keys.includes(key)) keys.push(key)
  }
  if (keys.length !== 2 || !keys.includes(own)) return undefined
  const address = await check.derive(check.msk, keys)
  // The current rollup alone: a retired rollup's record derives another address from the same keys.
  const outcome = await resolveOxideIdentity(
    { ...check.generations, admissibleRollupVersions: new Set([check.generations.rollupVersion]) },
    check.bootstrap,
    address,
  )
  if (outcome.kind !== "verified" || !sameAddress(outcome.identity.account, account))
    return undefined
  return { identity: outcome.identity, passkeys: keys, address }
}

const MARK = "zkm.once.movedAccount"

/** The front's storage, whose tab stash keeps the mark across the reload. */
type Storage = WalletPlatform["storage"]

/** Leaves the reloaded page the account the wallet moved to; a tab without storage shows no line. */
export function markMovedAccount(storage: Storage, address: string): void {
  bestEffortSync("storage.unavailable", () => storage.tabStash.set(MARK, address), undefined)
}

/** The account the mark names; undefined without one, or without storage. */
export function movedAccountMark(storage: Storage): string | undefined {
  return bestEffortSync(
    "storage.unavailable",
    () => storage.tabStash.get(MARK) ?? undefined,
    undefined,
  )
}

export function clearMovedAccountMark(storage: Storage): void {
  bestEffortSync("storage.unavailable", () => storage.tabStash.remove(MARK), undefined)
}

/**
 * What Home's moved-account line says: the switch, on the load it reloaded into, as an add cancelled
 * here that ran after all where it was one; and whether money may wait at the address before.
 */
export interface MovedLine {
  notice?: "moved" | "afterAll"
  left: boolean
}

/**
 * Home's line after a switch: its notice once (`once`), and the money line for as long as the
 * catch-up's mark says money stays at the address before and no check found it empty since.
 */
export function selectMovedLine(
  once: boolean,
  mark: RotationMark | undefined,
  history: AccountHistory,
): MovedLine | undefined {
  const emptied =
    history.kind === "rotation" &&
    (history.status.kind === "empty" || history.status.kind === "moved")
  const left = mark?.left !== undefined && !emptied
  if (!once && !left) return undefined
  if (!once) return { left }
  return { notice: mark?.left === "afterAll" ? "afterAll" : "moved", left }
}
