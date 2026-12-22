import { bestEffortSync } from "@obsidion/core/errors"
import {
  authKeyPubkeyHex,
  MAX_PASSKEY_CANDIDATES,
  resolveOxideIdentity,
  type AnchoredKey,
  type BoundedAuthKeys,
  type OxideIdentityDeps,
  type VerifiedOxideIdentity,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { normalizePubkeyHex } from "@obsidion/sdk"

type Fr = AnchoredKey["msk"]
type Address = Parameters<typeof resolveOxideIdentity>[1]

export interface MovedAccountCheck {
  generations: OxideIdentityDeps
  bootstrap: Address
  accounts: readonly Address[]
  record: { pubkey: string; passkeySet?: readonly string[] }
  msk: Fr
  readAuthKeys: (account: Address) => Promise<BoundedAuthKeys>
  derive: (msk: Fr, passkeys: readonly string[]) => Promise<string>
}

export interface MovedAccount {
  identity: VerifiedOxideIdentity
  passkeys: readonly string[]
  address: string
}

export const sameAddress = (left: string, right: string) =>
  left.toLowerCase() === right.toLowerCase()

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

type Storage = WalletPlatform["storage"]

export function markMovedAccount(storage: Storage, address: string): void {
  bestEffortSync("storage.unavailable", () => storage.tabStash.set(MARK, address), undefined)
}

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
