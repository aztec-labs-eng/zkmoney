import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  computePasskeyHash,
  computePasskeySetImmutablesHash,
  passkeySetSlots,
} from "@oxide/oxide-lib/account_address.js"
import { MAX_ACCOUNT_PASSKEYS } from "@oxide/oxide-lib/oxide_constants.gen.js"
import type { AlphaAuthProvider } from "../auth/AlphaAuthProvider.js"

export { MAX_ACCOUNT_PASSKEYS }

export interface AlphaPasskeySet {
  readonly keys: readonly string[]
  readonly commitments: readonly Fr[]
  readonly slots: readonly Fr[]
  readonly immutablesHash: Fr
}

export function normalizePubkeyHex(pubkeyHex: string): string {
  const raw = pubkeyHex.replace(/^0x/i, "").toLowerCase()
  if (!/^[0-9a-f]{128}$/.test(raw))
    throw new Error("alphaPasskeySet: expected a 64-byte x||y key as hex")
  return raw
}

export async function pubkeyHexOf(provider: AlphaAuthProvider): Promise<string> {
  const [x, y] = await provider.getPubkeys()
  return Buffer.concat([x, y]).toString("hex")
}

export async function alphaPasskeySet(passkeys: readonly string[]): Promise<AlphaPasskeySet> {
  const keys = passkeys.map(normalizePubkeyHex)
  if (keys.length === 0 || keys.length > MAX_ACCOUNT_PASSKEYS) {
    throw new Error(
      `alphaPasskeySet: a set holds 1 to ${MAX_ACCOUNT_PASSKEYS} passkeys, not ${keys.length}`,
    )
  }
  if (new Set(keys).size !== keys.length) throw new Error("alphaPasskeySet: duplicate passkey")

  const hashed = await Promise.all(
    keys.map(async (key) => {
      const raw = Buffer.from(key, "hex")
      const commitment = await computePasskeyHash({ x: raw.subarray(0, 32), y: raw.subarray(32) })
      return { key, commitment }
    }),
  )
  const slots = passkeySetSlots(hashed.map((h) => h.commitment))
  const ordered = slots
    .slice(0, hashed.length)
    .map((slot) => hashed.find((h) => h.commitment.equals(slot))!)
  return Object.freeze({
    keys: Object.freeze(ordered.map((h) => h.key)),
    commitments: Object.freeze(ordered.map((h) => h.commitment)),
    slots: Object.freeze(slots),
    immutablesHash: await computePasskeySetImmutablesHash(slots),
  })
}

export function passkeySetHas(set: AlphaPasskeySet, pubkeyHex: string): boolean {
  return set.keys.includes(normalizePubkeyHex(pubkeyHex))
}

export async function providerPasskeySet(
  ownPubkeyHex: string,
  passkeys?: readonly string[],
): Promise<AlphaPasskeySet> {
  const set = await alphaPasskeySet(passkeys ?? [ownPubkeyHex])
  if (!passkeySetHas(set, ownPubkeyHex)) {
    throw new Error("alphaPasskeySet: the provider's signing key is not in its passkey set")
  }
  return set
}

export function lazyPasskeySet(
  compute: () => Promise<AlphaPasskeySet>,
): () => Promise<AlphaPasskeySet> {
  let pending: Promise<AlphaPasskeySet> | undefined
  return () => {
    if (!pending) {
      const started = compute()
      started.catch(() => {
        if (pending === started) pending = undefined
      })
      pending = started
    }
    return pending
  }
}
